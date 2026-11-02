const CENTRE_HZ = 1900
const FILTER_MS = 4
const KAISER_BETA = 6

function besselI0(x: number): number {
  let sum = 1
  let term = 1
  for (let k = 1; k < 32; k++) {
    term *= (x / (2 * k)) ** 2
    sum += term
  }
  return sum
}

/** A linear-phase low-pass filter, so every frequency is delayed by the same amount. */
function lowPassTaps(sampleRate: number, cutoffHz: number): Float64Array {
  const length = Math.round((FILTER_MS * sampleRate) / 1000) | 1
  const middle = (length - 1) / 2
  const taps = new Float64Array(length)

  let total = 0
  for (let i = 0; i < length; i++) {
    const t = i - middle
    const ideal =
      t === 0
        ? (2 * cutoffHz) / sampleRate
        : Math.sin((2 * Math.PI * cutoffHz * t) / sampleRate) / (Math.PI * t)
    const edge = t / (middle + 1)
    taps[i] = ideal * (besselI0(KAISER_BETA * Math.sqrt(1 - edge * edge)) / besselI0(KAISER_BETA))
    total += taps[i]
  }
  return taps.map((tap) => tap / total)
}

/**
 * Reads the instantaneous frequency of the signal, sample by sample.
 *
 * An FFT only sees 100 Hz steps across a 10 ms window, far too coarse for a pixel that
 * lasts 0.275 ms. So this shifts the signal down around 0 Hz, filters out everything
 * else, and measures how far the phase turns between two samples. That turn is the
 * frequency, with no steps, and it does not depend on how loud the signal is.
 */
export class FmDemodulator {
  private readonly taps: Float64Array
  private readonly delayI: Float64Array
  private readonly delayQ: Float64Array
  private readonly step: number
  private readonly hzPerRadian: number
  private cursor = 0
  private phase = 0
  private lastI = 0
  private lastQ = 0

  constructor(sampleRate: number, cutoffHz: number = 2200) {
    this.taps = lowPassTaps(sampleRate, cutoffHz)
    // Twice the length, so each convolution reads one unbroken run.
    this.delayI = new Float64Array(this.taps.length * 2)
    this.delayQ = new Float64Array(this.taps.length * 2)
    this.step = (2 * Math.PI * CENTRE_HZ) / sampleRate
    this.hzPerRadian = sampleRate / (2 * Math.PI)
  }

  process(input: Float32Array, output: Float32Array): void {
    const { taps, delayI, delayQ, step, hzPerRadian } = this
    const length = taps.length
    let { cursor, phase, lastI, lastQ } = this

    for (let n = 0; n < input.length; n++) {
      const inPhase = input[n] * Math.cos(phase)
      const quadrature = -input[n] * Math.sin(phase)
      phase += step
      if (phase > 2 * Math.PI) phase -= 2 * Math.PI

      cursor = cursor === 0 ? length - 1 : cursor - 1
      delayI[cursor] = delayI[cursor + length] = inPhase
      delayQ[cursor] = delayQ[cursor + length] = quadrature

      let i = 0
      let q = 0
      for (let k = 0; k < length; k++) {
        i += taps[k] * delayI[cursor + k]
        q += taps[k] * delayQ[cursor + k]
      }

      output[n] = CENTRE_HZ + hzPerRadian * Math.atan2(q * lastI - i * lastQ, i * lastI + q * lastQ)
      lastI = i
      lastQ = q
    }

    this.cursor = cursor
    this.phase = phase
    this.lastI = lastI
    this.lastQ = lastQ
  }
}
