import { describe, expect, it } from 'vitest'

import { Robot36Decoder, type LockSource } from '../decoder'
import { encodeRobot36 } from '../encoder'
import { compareImages, type RgbaImage } from '../image'
import { HEADER_MS, HEIGHT, LINE_MS, SIGNAL_MS, WIDTH } from '../robot36'
import { samplePicture } from '../samplePicture'
import { encodeWav } from '../wav'

const SAMPLE_RATE = 48_000

interface Received {
  image: RgbaImage
  rows: Set<number>
  source: LockSource | null
  ends: { lines: number; complete: boolean }[]
}

/** Feeds the decoder in uneven blocks, as a browser does. */
function receive(samples: Float32Array, sampleRate = SAMPLE_RATE): Received {
  const image = { width: WIDTH, height: HEIGHT, data: new Uint8ClampedArray(WIDTH * HEIGHT * 4) }
  const received: Received = { image, rows: new Set(), source: null, ends: [] }
  const decoder = new Robot36Decoder(sampleRate, {
    onStart: (source) => (received.source = source),
    onLine: (y, rgba) => {
      image.data.set(rgba, y * WIDTH * 4)
      received.rows.add(y)
    },
    onEnd: (info) => received.ends.push(info),
  })

  const blocks = [128, 777, 2048, 1, 4096, 333]
  for (let at = 0, i = 0; at < samples.length; i++) {
    const end = Math.min(samples.length, at + blocks[i % blocks.length])
    decoder.push(samples.subarray(at, end))
    at = end
  }
  decoder.flush()
  return received
}

function picture(paint: (x: number, y: number) => ArrayLike<number>): RgbaImage {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4)
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const colour = paint(x, y)
      data.set([colour[0], colour[1], colour[2], 255], (y * WIDTH + x) * 4)
    }
  }
  return { width: WIDTH, height: HEIGHT, data }
}

function withNoise(samples: Float32Array, snrDb: number): Float32Array {
  let seed = 12345
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647

  const power = samples.reduce((sum, s) => sum + s * s, 0) / samples.length
  const deviation = Math.sqrt(power / 10 ** (snrDb / 10))
  return samples.map((sample) => {
    const gaussian = Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random())
    return sample + deviation * gaussian
  })
}

/** Plays samples back at a slightly different speed, like two sound cards that disagree. */
function withClockError(samples: Float32Array, ratio: number): Float32Array {
  const output = new Float32Array(Math.floor((samples.length - 1) / ratio))
  for (let i = 0; i < output.length; i++) {
    const place = i * ratio
    const left = Math.floor(place)
    output[i] = samples[left] + (samples[left + 1] - samples[left]) * (place - left)
  }
  return output
}

function measuredTone(samples: Float32Array, fromMs: number, toMs: number): number {
  const from = Math.round((fromMs * SAMPLE_RATE) / 1000)
  const to = Math.round((toMs * SAMPLE_RATE) / 1000)
  let crossings = 0
  let first = -1
  let last = -1
  for (let i = from + 1; i < to; i++) {
    if (samples[i - 1] < 0 && samples[i] >= 0) {
      const at = i - 1 + samples[i - 1] / (samples[i - 1] - samples[i])
      if (first < 0) first = at
      last = at
      crossings++
    }
  }
  return ((crossings - 1) * SAMPLE_RATE) / (last - first)
}

const sample = samplePicture()
const sampleSignal = encodeRobot36(sample, SAMPLE_RATE)
const checkerboard = picture((x, y) => {
  const white = (Math.floor(x / 16) + Math.floor(y / 16)) % 2
  return white ? [235, 235, 235] : [20, 20, 20]
})

describe('similarity metric', () => {
  it('scores identical pictures as perfect', () => {
    expect(compareImages(sample, sample)).toMatchObject({ percent: 100, psnr: Infinity })
  })

  it('tells different pictures apart', () => {
    const other = picture(() => [128, 128, 128])
    const flipped = picture((x, y) => {
      const i = ((HEIGHT - 1 - y) * WIDTH + x) * 4
      return sample.data.subarray(i, i + 3)
    })
    expect(compareImages(sample, other).psnr).toBeLessThan(15)
    expect(compareImages(sample, flipped).psnr).toBeLessThan(20)
  })
})

describe('Robot 36 encoder', () => {
  it('lasts exactly as long as the mode says', () => {
    expect(LINE_MS).toBe(150)
    expect(SIGNAL_MS).toBe(36_910)
    expect(sampleSignal.length).toBe((SIGNAL_MS * SAMPLE_RATE) / 1000)
  })

  it('opens with the standard header announcing mode 8', () => {
    const leader = 300
    const tone = (from: number, to: number) => measuredTone(sampleSignal, from, to)

    expect(tone(10, 290)).toBeCloseTo(1900, 0)
    expect(tone(302, 308)).toBeCloseTo(1200, -1)
    expect(tone(320, 600)).toBeCloseTo(1900, 0)

    const bitsStart = leader * 2 + 10 + 30
    const bits = Array.from({ length: 8 }, (_, bit) =>
      tone(bitsStart + bit * 30 + 2, bitsStart + (bit + 1) * 30 - 2),
    )
    // 0001000 sent lowest bit first, then the even parity bit.
    const expected = [1300, 1300, 1300, 1100, 1300, 1300, 1300, 1100]
    bits.forEach((hz, bit) => expect(Math.abs(hz - expected[bit])).toBeLessThan(15))
  })

  it('starts each line on a 9 ms, 1200 Hz sync pulse', () => {
    for (const line of [0, 1, 120, 239]) {
      const start = HEADER_MS + line * LINE_MS
      expect(Math.abs(measuredTone(sampleSignal, start + 1, start + 8) - 1200)).toBeLessThan(10)
    }
  })

  it('never jumps in level from one sample to the next, so it does not click', () => {
    let largest = 0
    for (let i = 1; i < sampleSignal.length; i++) {
      largest = Math.max(largest, Math.abs(sampleSignal[i] - sampleSignal[i - 1]))
    }
    expect(largest).toBeLessThan(0.25) // the steepest slope of a 2300 Hz sine at 48 kHz
  })
})

describe('round trip through sound', () => {
  it('brings the built-in picture back from samples alone', () => {
    const result = receive(sampleSignal)
    const similarity = compareImages(sample, result.image)

    console.info(
      `Built-in picture at ${SAMPLE_RATE} Hz: ${similarity.percent.toFixed(2)}% similar, ` +
        `PSNR ${similarity.psnr.toFixed(2)} dB, mean error ${similarity.meanError.toFixed(2)} of 255`,
    )
    expect(result.source).toBe('header')
    expect(result.rows.size).toBe(HEIGHT)
    expect(result.ends).toEqual([{ lines: HEIGHT, complete: true }])
    expect(similarity.percent).toBeGreaterThan(98)
    expect(similarity.psnr).toBeGreaterThan(30)
  })

  it('works at the other common sample rate', () => {
    const similarity = compareImages(sample, receive(encodeRobot36(sample, 44_100), 44_100).image)
    expect(similarity.psnr).toBeGreaterThan(30)
  })

  it('survives a 16-bit WAV file', () => {
    const wav = new DataView(encodeWav(sampleSignal, SAMPLE_RATE))
    expect(wav.getUint32(24, true)).toBe(SAMPLE_RATE)

    const samples = new Float32Array((wav.byteLength - 44) / 2)
    for (let i = 0; i < samples.length; i++) {
      samples[i] = wav.getInt16(44 + i * 2, true) / 0x8000
    }
    expect(compareImages(sample, receive(samples).image).psnr).toBeGreaterThan(30)
  })

  it('keeps hard edges and full black and white', () => {
    const similarity = compareImages(
      checkerboard,
      receive(encodeRobot36(checkerboard, SAMPLE_RATE)).image,
    )
    console.info(
      `Checkerboard: ${similarity.percent.toFixed(2)}%, ${similarity.psnr.toFixed(2)} dB`,
    )
    expect(similarity.psnr).toBeGreaterThan(28)
  })

  it('keeps pure colours', () => {
    const bars = picture((x) => {
      const bar = [
        [235, 235, 235],
        [235, 235, 16],
        [16, 235, 235],
        [16, 235, 16],
        [235, 16, 235],
        [235, 16, 16],
        [16, 16, 235],
        [16, 16, 16],
      ]
      return bar[Math.floor((x * bar.length) / WIDTH)]
    })
    expect(
      compareImages(bars, receive(encodeRobot36(bars, SAMPLE_RATE)).image).psnr,
    ).toBeGreaterThan(28)
  })
})

describe('imperfect signals', () => {
  it('does not care how loud the signal is', () => {
    const quiet = sampleSignal.map((value) => value * 0.02)
    expect(compareImages(sample, receive(quiet).image).psnr).toBeGreaterThan(30)
  })

  it('finds a signal that starts after some silence', () => {
    const delayed = new Float32Array(sampleSignal.length + 35_123)
    delayed.set(sampleSignal, 35_123)
    expect(compareImages(sample, receive(delayed).image).psnr).toBeGreaterThan(30)
  })

  it('still gives a recognisable picture with noise at 20 dB SNR', () => {
    const similarity = compareImages(sample, receive(withNoise(sampleSignal, 20)).image)
    console.info(`Noise at 20 dB SNR: ${similarity.psnr.toFixed(2)} dB`)
    expect(similarity.psnr).toBeGreaterThan(24)
  })

  it('stays straight when the two clocks disagree', () => {
    for (const ratio of [1.001, 0.999]) {
      const similarity = compareImages(sample, receive(withClockError(sampleSignal, ratio)).image)
      console.info(
        `Clock off by ${((ratio - 1) * 100).toFixed(1)}%: ${similarity.psnr.toFixed(2)} dB`,
      )
      expect(similarity.psnr).toBeGreaterThan(27)
    }
  })

  it('joins a transmission already under way', () => {
    const joinAtLine = 80
    const from = Math.round(((HEADER_MS + joinAtLine * LINE_MS) * SAMPLE_RATE) / 1000) + 500
    const result = receive(sampleSignal.subarray(from))

    expect(result.source).toBe('sync')
    expect(result.rows.size).toBeGreaterThan(HEIGHT - joinAtLine - 8)
    expect(result.ends[0].complete).toBe(false)
  })

  it('stops painting when a signal cuts out', () => {
    const cutAt = Math.round(((HEADER_MS + 100 * LINE_MS) * SAMPLE_RATE) / 1000)
    const padded = new Float32Array(cutAt + SAMPLE_RATE * 10)
    padded.set(sampleSignal.subarray(0, cutAt))
    const result = receive(padded)

    expect(result.ends).toHaveLength(1)
    expect(result.ends[0].complete).toBe(false)
    expect(result.ends[0].lines).toBeLessThan(120)
  })

  it('receives two pictures in a row', () => {
    const twice = new Float32Array(sampleSignal.length * 2 + SAMPLE_RATE)
    twice.set(sampleSignal)
    twice.set(sampleSignal, sampleSignal.length + SAMPLE_RATE)
    expect(receive(twice).ends).toEqual([
      { lines: HEIGHT, complete: true },
      { lines: HEIGHT, complete: true },
    ])
  })

  it('sees no picture in silence or noise', () => {
    const silence = new Float32Array(SAMPLE_RATE * 3)
    const noise = withNoise(
      silence.map(() => 0.0001),
      -40,
    )
    for (const signal of [silence, noise]) {
      const result = receive(signal)
      expect(result.source).toBeNull()
      expect(result.rows.size).toBe(0)
    }
  })
})
