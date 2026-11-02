/* global AudioWorkletProcessor, registerProcessor */

const BLOCK = 2048

/** Hands microphone samples to the page in blocks, off the audio thread. */
class CaptureProcessor extends AudioWorkletProcessor {
  block = new Float32Array(BLOCK)
  filled = 0

  process(inputs) {
    const channel = inputs[0][0]
    if (channel) {
      this.block.set(channel, this.filled)
      this.filled += channel.length
      if (this.filled + channel.length > BLOCK) {
        this.port.postMessage(this.block.slice(0, this.filled))
        this.filled = 0
      }
    }
    return true
  }
}

registerProcessor('jingo-capture', CaptureProcessor)
