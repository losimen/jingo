/** Where the volume control starts. SSTV is harsh, so this is deliberately quiet. */
export const DEFAULT_VOLUME = 35

const MAX_GAIN = 0.6
const FADE_S = 0.02
const START_DELAY_S = 0.08

/** Ears hear loudness on a curve, so a squared slider feels even from end to end. */
export function volumeToGain(volume: number): number {
  return MAX_GAIN * (volume / 100) ** 2
}

/** Plays samples and reports how far playback has got. Create it from a click. */
export class SignalPlayer {
  private readonly context = new AudioContext()
  private readonly gain = this.context.createGain()
  private source: AudioBufferSourceNode | null = null
  private volume = 0
  private startsAt = 0

  constructor() {
    this.gain.gain.value = 0
    this.gain.connect(this.context.destination)
  }

  get sampleRate(): number {
    return this.context.sampleRate
  }

  /** Samples that have reached the speakers so far. */
  get playedSamples(): number {
    const latency = this.context.outputLatency || 0
    const elapsed = this.context.currentTime - this.startsAt - latency
    return Math.max(0, Math.floor(elapsed * this.context.sampleRate))
  }

  setVolume(volume: number): void {
    this.volume = volume
    if (this.source) {
      this.gain.gain.setTargetAtTime(volumeToGain(volume), this.context.currentTime, FADE_S)
    }
  }

  /** Unlocks audio. Browsers only allow this from a click, so call it first. */
  wake(): Promise<void> {
    return this.context.resume()
  }

  play(samples: Float32Array, onEnded: () => void): void {
    const buffer = this.context.createBuffer(1, samples.length, this.context.sampleRate)
    buffer.copyToChannel(samples, 0)

    const source = this.context.createBufferSource()
    source.buffer = buffer
    source.connect(this.gain)
    source.onended = () => {
      if (this.source === source) {
        this.source = null
        onEnded()
      }
    }

    this.source = source
    this.startsAt = this.context.currentTime + START_DELAY_S
    this.gain.gain.cancelScheduledValues(this.context.currentTime)
    this.gain.gain.setValueAtTime(0, this.context.currentTime)
    this.gain.gain.setTargetAtTime(volumeToGain(this.volume), this.startsAt, FADE_S)
    source.start(this.startsAt)
  }

  stop(): void {
    const { source } = this
    if (!source) return

    this.source = null
    const now = this.context.currentTime
    this.gain.gain.setTargetAtTime(0, now, FADE_S / 2)
    source.stop(now + FADE_S * 3)
  }
}
