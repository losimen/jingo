export interface RgbaImage {
  width: number
  height: number
  data: Uint8ClampedArray
}

export interface Similarity {
  /** 100 means every channel of every pixel matches exactly. */
  percent: number
  /** Mean absolute error per channel, on the 0 to 255 scale. */
  meanError: number
  /** Peak signal-to-noise ratio in dB. Above 30 is hard to tell apart by eye. */
  psnr: number
}

/** Compares the RGB channels of two images of the same size. Alpha is ignored. */
export function compareImages(a: RgbaImage, b: RgbaImage): Similarity {
  if (a.width !== b.width || a.height !== b.height) {
    throw new RangeError('Images must be the same size')
  }

  let absolute = 0
  let squared = 0
  for (let i = 0; i < a.data.length; i += 4) {
    for (let channel = 0; channel < 3; channel++) {
      const difference = a.data[i + channel] - b.data[i + channel]
      absolute += Math.abs(difference)
      squared += difference * difference
    }
  }

  const channels = a.width * a.height * 3
  const meanError = absolute / channels
  const meanSquared = squared / channels
  return {
    percent: 100 * (1 - meanError / 255),
    meanError,
    psnr: meanSquared === 0 ? Infinity : 10 * Math.log10((255 * 255) / meanSquared),
  }
}
