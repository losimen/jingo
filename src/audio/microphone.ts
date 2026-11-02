import captureWorklet from './capture.worklet.js?url'

export type MicrophoneProblem = 'unavailable' | 'blocked' | 'missing'

export interface Microphone {
  sampleRate: number
  stop(): void
}

export function microphoneProblem(error: unknown): MicrophoneProblem {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'blocked'
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'missing'
  return 'unavailable'
}

/** Asks for the microphone. Call this only after someone asks to use it. */
export async function openMicrophone(
  onSamples: (samples: Float32Array) => void,
): Promise<Microphone> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('This browser has no microphone access')
  }

  // Browsers clean up voices by default, and that filtering destroys these tones.
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  })

  const context = new AudioContext()
  try {
    await context.resume()
    await context.audioWorklet.addModule(captureWorklet)
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop())
    void context.close()
    throw error
  }

  const input = context.createMediaStreamSource(stream)
  const capture = new AudioWorkletNode(context, 'jingo-capture', { numberOfOutputs: 1 })
  // Silent, so the graph keeps running without feeding the mic back into the speakers.
  const silence = context.createGain()
  silence.gain.value = 0

  capture.port.onmessage = (event: MessageEvent<Float32Array>) => onSamples(event.data)
  input.connect(capture).connect(silence).connect(context.destination)

  return {
    sampleRate: context.sampleRate,
    stop() {
      capture.port.onmessage = null
      input.disconnect()
      stream.getTracks().forEach((track) => track.stop())
      void context.close()
    },
  }
}
