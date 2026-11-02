import { FmDemodulator } from './demodulator'
import {
  CHROMA_WIDTH,
  HEADER_MS,
  HEIGHT,
  HZ,
  LINE_MS,
  LINE_OFFSET_MS,
  MS,
  VIS_CODE,
  WIDTH,
  blueOf,
  greenOf,
  hzToLevel,
  redOf,
} from './robot36'

export type LockSource = 'header' | 'sync'

export interface DecoderEvents {
  /** A transmission was found. Lines follow. */
  onStart?(source: LockSource): void
  /**
   * A row is ready. The buffer is reused, so copy it to keep it. A row can arrive twice:
   * its colour is only complete once the next line brings the other chroma channel.
   */
  onLine?(y: number, rgba: Uint8ClampedArray): void
  /** The picture finished, or the signal went away. */
  onEnd?(info: { lines: number; complete: boolean }): void
}

/** Seconds of history. Long enough to look back at a whole header and one line. */
const HISTORY_S = 1.5
const MAX_BLOCK = 4096

const HOP_MS = 2
/** The header check looks this far behind the search position. */
const LOOK_BACK_MS = 170
const HEADER_LOOKAHEAD_MS = MS.visBit * 10 + 20

const SYNC_SEARCH_MS = 3
const FLUSH_MS = SYNC_SEARCH_MS + 7
/** Halfway between the sync tone and the black porch that always follows it. */
const SYNC_SPLIT_HZ = (HZ.sync + HZ.black) / 2
const SYNC_SPAN_HZ = (HZ.black - HZ.sync) / 2
/** A perfect pulse scores 1. Below this, the line runs on timing alone. */
const SYNC_MIN_SCORE = 0.5
const MAX_MISSED_SYNCS = 16
const PULSES_TO_LOCK = 4

/** Long-run tracking gains: follow a slow clock mismatch, ignore jitter on one line. */
const POSITION_GAIN = 0.3
const PERIOD_GAIN = 0.03
const MAX_PERIOD_ERROR = 0.02

interface Edge {
  left: number
  right: number
}

const LUMA_EDGE: Edge = { left: 1, right: 2 }
const CHROMA_EDGE: Edge = { left: 0, right: 1 }

function clamp(value: number, low: number, high: number): number {
  return value < low ? low : value > high ? high : value
}

/**
 * Turns samples into picture rows as they arrive, so it works the same for a file, a
 * playing signal or a microphone. Push samples in any size of block.
 *
 * It keeps a running total of the demodulated frequency, which gives the mean of any
 * stretch of time in one subtraction. A pixel is then the mean frequency over exactly
 * that pixel's slot.
 */
export class Robot36Decoder {
  private readonly perMs: number
  private readonly demodulator: FmDemodulator
  private readonly mask: number
  private readonly toneTotals: Float64Array
  private readonly syncTotals: Float64Array
  private readonly block = new Float32Array(MAX_BLOCK)

  private head = 0
  private toneTotal = 0
  private syncTotal = 0

  private receiving = false
  private cursor = 0
  private pulseAt = -Infinity
  private pulses = 0

  private source: LockSource = 'header'
  private y = 0
  private expectedAt = 0
  private period = 0
  private syncs = 0
  private missed = 0

  private readonly nominalPeriod: number
  private readonly luma = new Float32Array(WIDTH)
  private readonly lastLuma = new Float32Array(WIDTH)
  private readonly cr = new Float32Array(CHROMA_WIDTH).fill(128)
  private readonly cb = new Float32Array(CHROMA_WIDTH).fill(128)
  private readonly row = new Uint8ClampedArray(WIDTH * 4)

  constructor(
    sampleRate: number,
    private readonly events: DecoderEvents = {},
  ) {
    this.perMs = sampleRate / 1000
    this.nominalPeriod = LINE_MS * this.perMs
    this.cursor = LOOK_BACK_MS * this.perMs
    this.demodulator = new FmDemodulator(sampleRate)

    let capacity = 1
    while (capacity < HISTORY_S * sampleRate) capacity *= 2
    this.mask = capacity - 1
    this.toneTotals = new Float64Array(capacity)
    this.syncTotals = new Float64Array(capacity)
  }

  /** The line now being received, with a fraction, for drawing a smooth scan head. */
  get position(): number | null {
    if (!this.receiving) return null
    return this.y + clamp((this.head - this.expectedAt) / this.period, 0, 1)
  }

  push(samples: Float32Array): void {
    for (let start = 0; start < samples.length; start += MAX_BLOCK) {
      this.ingest(samples.subarray(start, Math.min(start + MAX_BLOCK, samples.length)))
      this.run()
    }
  }

  /** Call when the signal has ended, to finish the picture from what was received. */
  flush(): void {
    // Pushes the filter's last samples through, enough to read a line that just ended.
    this.push(new Float32Array(Math.ceil(FLUSH_MS * this.perMs)))
    if (this.receiving) this.finish(false)
  }

  private ingest(samples: Float32Array): void {
    const tones = this.block
    this.demodulator.process(samples, tones)

    for (let i = 0; i < samples.length; i++) {
      const hz = tones[i]
      this.toneTotal += hz
      this.syncTotal += clamp((SYNC_SPLIT_HZ - hz) / SYNC_SPAN_HZ, -1, 1)
      this.head++
      this.toneTotals[this.head & this.mask] = this.toneTotal
      this.syncTotals[this.head & this.mask] = this.syncTotal
    }
  }

  private run(): void {
    while (this.receiving ? this.stepLine() : this.stepSearch());
  }

  private meanTone(from: number, to: number): number {
    const a = Math.round(from)
    const b = Math.max(a + 1, Math.round(to))
    return (this.toneTotals[b & this.mask] - this.toneTotals[a & this.mask]) / (b - a)
  }

  private meanSync(from: number, to: number): number {
    const a = Math.round(from)
    const b = Math.max(a + 1, Math.round(to))
    return (this.syncTotals[b & this.mask] - this.syncTotals[a & this.mask]) / (b - a)
  }

  /**
   * How much the signal at this moment looks like the start of a line, from -1 to 1.
   * The position comes from the rise out of the pulse, compared over equal spans on both
   * sides so it lands on the middle of the edge. An uneven comparison lands late.
   */
  private syncScore(at: number): number {
    const { perMs } = this
    const edge = at + MS.sync * perMs
    const span = MS.syncPorch * perMs
    const rise = (this.meanSync(edge - span, edge) - this.meanSync(edge, edge + span)) / 2
    return Math.min(rise, this.meanSync(at, edge - span))
  }

  private stepSearch(): boolean {
    const { perMs } = this
    if (this.head < this.cursor + HEADER_LOOKAHEAD_MS * perMs) return false

    if (this.readHeader(this.cursor) || this.readPulse(this.cursor)) return true

    this.cursor += HOP_MS * perMs
    return true
  }

  private readHeader(t: number): boolean {
    const { perMs } = this
    const leader = this.meanTone(t - LOOK_BACK_MS * perMs, t - 20 * perMs)
    if (Math.abs(leader - HZ.leader) > 80) return false
    const startBit = this.meanTone(t + 3 * perMs, t + 27 * perMs)
    if (Math.abs(startBit - HZ.sync) > 60) return false

    let edge = t
    let steepest = -Infinity
    for (let at = t - 2 * perMs; at <= t + 12 * perMs; at += 1) {
      const drop = this.meanTone(at - 10 * perMs, at) - this.meanTone(at, at + 10 * perMs)
      if (drop > steepest) {
        steepest = drop
        edge = at
      }
    }

    const bitTone = (bit: number) => {
      const start = edge + (bit + 1) * MS.visBit * perMs
      return this.meanTone(start + 6 * perMs, start + (MS.visBit - 6) * perMs)
    }

    let code = 0
    let ones = 0
    for (let bit = 0; bit < 8; bit++) {
      const one = bitTone(bit) < (HZ.visOne + HZ.visZero) / 2
      if (one) {
        ones++
        if (bit < 7) code |= 1 << bit
      }
    }
    if (ones % 2 !== 0 || code !== VIS_CODE) return false
    if (Math.abs(bitTone(8) - HZ.sync) > 70) return false

    this.begin(edge + (HEADER_MS - MS.leader * 2 - MS.break) * perMs, this.nominalPeriod, 'header')
    return true
  }

  /** Catches a signal that started before anyone listened: pulses exactly one line apart. */
  private readPulse(t: number): boolean {
    const { perMs, nominalPeriod } = this
    if (t - this.pulseAt < 20 * perMs || this.syncScore(t) < SYNC_MIN_SCORE) return false

    let at = t
    let best = -Infinity
    for (let probe = t; probe <= t + 2 * HOP_MS * perMs; probe += 1) {
      const score = this.syncScore(probe)
      if (score > best) {
        best = score
        at = probe
      }
    }

    const gap = at - this.pulseAt
    const inStep = Math.abs(gap - nominalPeriod) < nominalPeriod * MAX_PERIOD_ERROR
    this.pulses = inStep ? this.pulses + 1 : 1
    this.pulseAt = at

    if (this.pulses < PULSES_TO_LOCK) return false
    this.begin(at + gap, gap, 'sync')
    return true
  }

  private begin(lineStart: number, period: number, source: LockSource): void {
    this.receiving = true
    this.source = source
    this.y = 0
    this.expectedAt = lineStart
    this.period = period
    this.syncs = 0
    this.missed = 0
    this.pulses = 0
    this.cr.fill(128)
    this.cb.fill(128)
    this.events.onStart?.(source)
  }

  private stepLine(): boolean {
    const { perMs, period } = this
    const radius = SYNC_SEARCH_MS * perMs
    if (this.head < this.expectedAt + period + radius) return false

    let found = this.expectedAt
    let best = -Infinity
    for (let at = -radius; at <= radius; at += 1) {
      const score = this.syncScore(this.expectedAt + at)
      if (score > best) {
        best = score
        found = this.expectedAt + at
      }
    }

    const lineStart = this.track(found, best)
    this.readLine(lineStart)

    if (this.missed >= MAX_MISSED_SYNCS || this.y >= HEIGHT) {
      this.finish(this.y >= HEIGHT)
    } else {
      this.expectedAt = lineStart + this.period
    }
    return true
  }

  /**
   * Keeps lines straight when the sender's clock and ours disagree, which would otherwise
   * slant the picture. Early on it trusts each pulse, then it settles to a slow average.
   */
  private track(found: number, score: number): number {
    if (score < SYNC_MIN_SCORE) {
      this.missed++
      return this.expectedAt
    }

    this.missed = 0
    this.syncs++
    const n = this.syncs
    const error = found - this.expectedAt
    if (n === 1) return found

    const positionGain = Math.max(POSITION_GAIN, (2 * (2 * n - 1)) / (n * (n + 1)))
    const periodGain = Math.max(PERIOD_GAIN, 6 / (n * (n + 1)))
    this.period = clamp(
      this.period + periodGain * error,
      this.nominalPeriod * (1 - MAX_PERIOD_ERROR),
      this.nominalPeriod * (1 + MAX_PERIOD_ERROR),
    )
    return this.expectedAt + positionGain * error
  }

  private readLine(start: number): void {
    const { perMs, y } = this
    const separator = start + LINE_OFFSET_MS.separator * perMs
    const isCr =
      this.meanTone(separator + perMs, separator + (MS.separator - 1) * perMs) < HZ.leader
    const chroma = isCr ? this.cr : this.cb

    this.readScan(start + LINE_OFFSET_MS.luma * perMs, MS.luma * perMs, this.luma, LUMA_EDGE)
    this.readScan(start + LINE_OFFSET_MS.chroma * perMs, MS.chroma * perMs, chroma, CHROMA_EDGE)

    // Joining mid-transmission: start on a Cr line, so pairs of rows line up.
    if (this.source === 'sync' && y === 0 && !isCr) return

    this.emit(y, this.luma)
    if (y % 2 === 1) this.emit(y - 1, this.lastLuma)

    this.lastLuma.set(this.luma)
    this.y = y + 1
  }

  private readScan(start: number, duration: number, target: Float32Array, edge: Edge): void {
    const pixel = duration / target.length
    for (let x = 0; x < target.length; x++) {
      const from = start + x * pixel
      target[x] = hzToLevel(this.meanTone(from, from + pixel))
    }

    // The tone next to a scan smears over its outer pixels. The nearest clean one is closer.
    const end = target.length - edge.right
    target.fill(target[edge.left], 0, edge.left)
    target.fill(target[end - 1], end)
  }

  private emit(y: number, luma: Float32Array): void {
    const { cr, cb, row } = this
    for (let x = 0; x < WIDTH; x++) {
      // Chroma has half the pixels, so blend the two nearest.
      const place = (x - 0.5) / 2
      const left = Math.max(0, Math.floor(place))
      const right = Math.min(CHROMA_WIDTH - 1, left + 1)
      const blend = clamp(place - left, 0, 1)
      const crHere = cr[left] + (cr[right] - cr[left]) * blend
      const cbHere = cb[left] + (cb[right] - cb[left]) * blend

      const i = x * 4
      row[i] = redOf(luma[x], crHere)
      row[i + 1] = greenOf(luma[x], cbHere, crHere)
      row[i + 2] = blueOf(luma[x], cbHere)
      row[i + 3] = 255
    }
    this.events.onLine?.(y, row)
  }

  private finish(complete: boolean): void {
    const lines = this.y
    this.receiving = false
    this.cursor = this.head
    this.pulseAt = -Infinity
    this.events.onEnd?.({ lines, complete })
  }
}
