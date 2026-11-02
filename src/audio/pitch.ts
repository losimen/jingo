import { FmDemodulator } from '@/sstv/demodulator'
import { encodeRobot36 } from '@/sstv/encoder'
import type { RgbaImage } from '@/sstv/image'
import { HEADER_MS, HEIGHT, HZ, LINE_MS } from '@/sstv/robot36'

/** How finely one line of the signal is read, across its 150 ms. */
export const LINE_POINTS = 600

const MAX_BLOCK = 4096
const HISTORY_S = 0.6
/** Half of the demodulator's 4 ms filter: every tone it reports is this late. */
const FILTER_DELAY_MS = 2
/** Enough for the highest tone, and cheap enough to run on page load. */
const QUIET_RATE = 12_000

/** Black is 0 and white is 1, so a sync pulse sits a little below 0. */
function heightOf(hz: number): number {
  const height = (hz - HZ.black) / (HZ.white - HZ.black)
  return height < -0.5 ? -0.5 : height > 1.1 ? 1.1 : height
}

/** Remembers the pitch of the last moments of sound, so a line of it can be read back. */
export class PitchHistory {
  private readonly demodulator: FmDemodulator
  private readonly tones: Float32Array
  private readonly block = new Float32Array(MAX_BLOCK)
  private readonly mask: number
  private readonly perLine: number
  private readonly slot: number
  private head = 0

  constructor(sampleRate: number) {
    this.demodulator = new FmDemodulator(sampleRate)
    this.perLine = (LINE_MS * sampleRate) / 1000
    this.slot = Math.max(1, Math.round(this.perLine / LINE_POINTS))

    let capacity = 1
    while (capacity < HISTORY_S * sampleRate) capacity *= 2
    this.tones = new Float32Array(capacity)
    this.mask = capacity - 1
  }

  push(samples: Float32Array): void {
    for (let start = 0; start < samples.length; start += MAX_BLOCK) {
      const part = samples.subarray(start, Math.min(start + MAX_BLOCK, samples.length))
      this.demodulator.process(part, this.block)
      for (let i = 0; i < part.length; i++) {
        this.tones[(this.head + i) & this.mask] = this.block[i]
      }
      this.head += part.length
    }
  }

  private toneAt(at: number): number {
    const from = Math.round(at)
    let total = 0
    for (let i = 0; i < this.slot; i++) total += this.tones[(from + i) & this.mask]
    return total / this.slot
  }

  /**
   * Reads the line now arriving, `progress` of the way through. Colour alternates from line
   * to line, so it blends two lines, and the part not heard yet comes from the line before.
   */
  readLine(progress: number, into: Float32Array): void {
    const { perLine, head, slot } = this
    const start = head - progress * perLine
    for (let i = 0; i < into.length; i++) {
      let at = start + (i / into.length) * perLine
      if (at + slot > head) at -= perLine
      into[i] = heightOf((this.toneAt(at) + this.toneAt(at - perLine)) / 2)
    }
  }
}

/**
 * The whole picture as its signal would sound: every row's pitch, from the real encoder and
 * the real demodulator, with no audio played. Rows come in pairs, one for each colour channel.
 */
export function signalShape(picture: RgbaImage): Float32Array {
  const samples = encodeRobot36(picture, QUIET_RATE)
  const tones = new Float32Array(samples.length)
  const demodulator = new FmDemodulator(QUIET_RATE)
  for (let start = 0; start < samples.length; start += MAX_BLOCK) {
    const end = Math.min(start + MAX_BLOCK, samples.length)
    demodulator.process(samples.subarray(start, end), tones.subarray(start, end))
  }

  const running = new Float64Array(tones.length + 1)
  for (let i = 0; i < tones.length; i++) running[i + 1] = running[i] + tones[i]

  const perMs = QUIET_RATE / 1000
  const perPoint = (LINE_MS * perMs) / LINE_POINTS
  const lineAt = (y: number, point: number) => {
    const start = (HEADER_MS + FILTER_DELAY_MS + y * LINE_MS) * perMs + point * perPoint
    const from = Math.min(Math.round(start), tones.length - 1)
    const to = Math.min(Math.max(from + 1, Math.round(start + perPoint)), tones.length)
    return (running[to] - running[from]) / (to - from)
  }

  const shape = new Float32Array(HEIGHT * LINE_POINTS)
  for (let y = 0; y < HEIGHT; y += 2) {
    for (let point = 0; point < LINE_POINTS; point++) {
      const height = heightOf((lineAt(y, point) + lineAt(y + 1, point)) / 2)
      shape[y * LINE_POINTS + point] = height
      shape[(y + 1) * LINE_POINTS + point] = height
    }
  }
  return shape
}
