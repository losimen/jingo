import type { RgbaImage } from './image'
import {
  CHROMA_WIDTH,
  HEIGHT,
  HZ,
  MS,
  SIGNAL_MS,
  VIS_CODE,
  WIDTH,
  cbOf,
  crOf,
  levelToHz,
  lumaOf,
} from './robot36'

/** Leaves headroom in a saved file. Playback volume is set separately. */
const AMPLITUDE = 0.8
const FADE_MS = 5
const LUMA_PIXEL_MS = MS.luma / WIDTH
const CHROMA_PIXEL_MS = MS.chroma / CHROMA_WIDTH

/**
 * Writes a sine whose phase carries across tone changes, so the sound has no clicks.
 * Each tone ends on its exact point in time, which stops rounding from adding up to drift.
 */
class ToneWriter {
  private written = 0
  private elapsedMs = 0
  private phase = 0

  constructor(
    private readonly samples: Float32Array,
    private readonly sampleRate: number,
  ) {}

  tone(hz: number, ms: number): void {
    this.elapsedMs += ms
    const end = Math.min(Math.round((this.elapsedMs * this.sampleRate) / 1000), this.samples.length)
    const step = (2 * Math.PI * hz) / this.sampleRate
    let phase = this.phase
    for (let i = this.written; i < end; i++) {
      this.samples[i] = AMPLITUDE * Math.sin(phase)
      phase += step
    }
    this.phase = phase % (2 * Math.PI)
    this.written = end
  }
}

function writeHeader(writer: ToneWriter): void {
  writer.tone(HZ.leader, MS.leader)
  writer.tone(HZ.sync, MS.break)
  writer.tone(HZ.leader, MS.leader)
  writer.tone(HZ.sync, MS.visBit)

  let ones = 0
  for (let bit = 0; bit < 7; bit++) {
    const one = (VIS_CODE >> bit) & 1
    ones += one
    writer.tone(one ? HZ.visOne : HZ.visZero, MS.visBit)
  }
  writer.tone(ones % 2 ? HZ.visOne : HZ.visZero, MS.visBit) // even parity
  writer.tone(HZ.sync, MS.visBit)
}

/** One line carries luma plus one colour channel. Pairs of lines share their chroma. */
function writeLine(writer: ToneWriter, image: RgbaImage, y: number): void {
  const { data } = image
  const row = y * WIDTH * 4

  writer.tone(HZ.sync, MS.sync)
  writer.tone(HZ.black, MS.syncPorch)

  for (let x = 0; x < WIDTH; x++) {
    const i = row + x * 4
    writer.tone(levelToHz(lumaOf(data[i], data[i + 1], data[i + 2])), LUMA_PIXEL_MS)
  }

  const isCr = y % 2 === 0
  const pairStart = (y - (y % 2)) * WIDTH * 4
  const chromaOf = isCr ? crOf : cbOf

  writer.tone(isCr ? HZ.separatorCr : HZ.separatorCb, MS.separator)
  writer.tone(HZ.leader, MS.chromaPorch)

  for (let x = 0; x < CHROMA_WIDTH; x++) {
    let sum = 0
    for (const start of [pairStart, pairStart + WIDTH * 4]) {
      for (const offset of [x * 8, x * 8 + 4]) {
        const i = start + offset
        sum += chromaOf(data[i], data[i + 1], data[i + 2])
      }
    }
    writer.tone(levelToHz(sum / 4), CHROMA_PIXEL_MS)
  }
}

/** Turns a 320 by 240 picture into Robot 36 audio samples. */
export function encodeRobot36(image: RgbaImage, sampleRate: number): Float32Array {
  if (image.width !== WIDTH || image.height !== HEIGHT) {
    throw new RangeError(`Robot 36 pictures are ${WIDTH} by ${HEIGHT}`)
  }

  const samples = new Float32Array(Math.round((SIGNAL_MS * sampleRate) / 1000))
  const writer = new ToneWriter(samples, sampleRate)

  writeHeader(writer)
  for (let y = 0; y < HEIGHT; y++) {
    writeLine(writer, image, y)
  }

  const fade = Math.round((FADE_MS * sampleRate) / 1000)
  for (let i = 0; i < fade; i++) {
    const gain = i / fade
    samples[i] *= gain
    samples[samples.length - 1 - i] *= gain
  }

  return samples
}
