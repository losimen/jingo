/**
 * Robot 36, a standard SSTV mode: a 320 by 240 colour picture in 36 seconds.
 *
 * Colour uses the studio range, where black is 16 and white is 235, the same as the
 * Robot36 Android receiver. Some libraries use 0 to 255 instead, so a picture swapped
 * with those comes out a little flat or a little too contrasty, but it still decodes.
 */

export const WIDTH = 320
export const HEIGHT = 240
export const CHROMA_WIDTH = WIDTH / 2

/** The mode number announced in the VIS header, the digital "hello" before the picture. */
export const VIS_CODE = 8

export const HZ = {
  black: 1500,
  white: 2300,
  sync: 1200,
  leader: 1900,
  visZero: 1300,
  visOne: 1100,
  /** Separator before a Cr line (even) and a Cb line (odd). */
  separatorCr: 1500,
  separatorCb: 2300,
} as const

export const MS = {
  leader: 300,
  break: 10,
  visBit: 30,
  sync: 9,
  syncPorch: 3,
  luma: 88,
  separator: 4.5,
  chromaPorch: 1.5,
  chroma: 44,
} as const

/** Offsets from the start of a line's sync pulse. */
export const LINE_OFFSET_MS = {
  luma: MS.sync + MS.syncPorch,
  separator: MS.sync + MS.syncPorch + MS.luma,
  chroma: MS.sync + MS.syncPorch + MS.luma + MS.separator + MS.chromaPorch,
} as const

export const LINE_MS = LINE_OFFSET_MS.chroma + MS.chroma

/** Leader, break, leader, then the VIS start bit, 8 bits and a stop bit. */
export const HEADER_MS = MS.leader * 2 + MS.break + MS.visBit * 10

export const SIGNAL_MS = HEADER_MS + LINE_MS * HEIGHT

export function levelToHz(level: number): number {
  return HZ.black + (level * (HZ.white - HZ.black)) / 255
}

export function hzToLevel(hz: number): number {
  return ((hz - HZ.black) * 255) / (HZ.white - HZ.black)
}

export function lumaOf(r: number, g: number, b: number): number {
  return 16 + (65.738 * r + 129.057 * g + 25.064 * b) / 256
}

export function cbOf(r: number, g: number, b: number): number {
  return 128 + (-37.945 * r - 74.494 * g + 112.439 * b) / 256
}

export function crOf(r: number, g: number, b: number): number {
  return 128 + (112.439 * r - 94.154 * g - 18.285 * b) / 256
}

export function redOf(y: number, cr: number): number {
  return (298.082 * (y - 16) + 408.583 * (cr - 128)) / 256
}

export function greenOf(y: number, cb: number, cr: number): number {
  return (298.082 * (y - 16) - 100.291 * (cb - 128) - 208.12 * (cr - 128)) / 256
}

export function blueOf(y: number, cb: number): number {
  return (298.082 * (y - 16) + 516.411 * (cb - 128)) / 256
}
