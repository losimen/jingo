import type { RgbaImage } from './image'
import { HEIGHT, WIDTH } from './robot36'

type Colour = readonly [number, number, number]

/** The picture is planned for how it arrives: night first, the sun halfway, people last. */
const SKY: ReadonlyArray<readonly [number, Colour]> = [
  [0, [4, 7, 18]],
  [0.32, [8, 19, 46]],
  [0.56, [20, 50, 86]],
  [0.74, [92, 106, 112]],
  [0.87, [238, 166, 86]],
  [1, [255, 132, 40]],
]

const INK: Colour = [13, 13, 13]
const AMBER: Colour = [255, 173, 56]
const WHITE: Colour = [255, 255, 255]

const HORIZON = 168
const SUN = { x: 226, y: 140, radius: 27 }
const MOON = { x: 58, y: 34, radius: 8 }
const MAST = { x: 74, foot: 195, tip: 92 }
const CABIN = { x: 196, y: 217, width: 17, height: 9 }
const FIGURE_X = 262
const WAVE_RINGS = 5

/** Far to near. Each hill is darker and less lost in the haze than the one behind it. */
const RIDGES = [
  { base: 152, reach: 15, scale: 74, seed: 3.1, depth: 0.2 },
  { base: 165, reach: 17, scale: 58, seed: 8.7, depth: 0.46 },
  { base: 179, reach: 15, scale: 46, seed: 14.2, depth: 0.7 },
  { base: 193, reach: 12, scale: 64, seed: 21.5, depth: 0.88 },
] as const

function clamp01(t: number): number {
  return Math.min(1, Math.max(0, t))
}

function mix(a: Colour, b: Colour, amount: number): Colour {
  const t = clamp01(amount)
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

/** Adds light without muddying what is underneath, as a glow does. */
function screen(base: Colour, light: Colour, amount: number): Colour {
  const lit: Colour = [
    255 - ((255 - base[0]) * (255 - light[0])) / 255,
    255 - ((255 - base[1]) * (255 - light[1])) / 255,
    255 - ((255 - base[2]) * (255 - light[2])) / 255,
  ]
  return mix(base, lit, amount)
}

function smooth(t: number): number {
  const x = clamp01(t)
  return x * x * (3 - 2 * x)
}

/** 1 inside, 0 outside, with a soft edge one unit wide. */
function inside(distance: number): number {
  return smooth(0.5 - distance)
}

function hash(x: number, y: number): number {
  const value = Math.sin(x * 127.1 + y * 311.7) * 43758.5453
  return value - Math.floor(value)
}

function noise(x: number, y: number): number {
  const cellX = Math.floor(x)
  const cellY = Math.floor(y)
  const u = smooth(x - cellX)
  const v = smooth(y - cellY)
  const top = hash(cellX, cellY) + (hash(cellX + 1, cellY) - hash(cellX, cellY)) * u
  const bottom = hash(cellX, cellY + 1) + (hash(cellX + 1, cellY + 1) - hash(cellX, cellY + 1)) * u
  return top + (bottom - top) * v
}

/** Layered noise, for edges with large shapes and smaller ones riding on them. */
function fractal(x: number, y: number, octaves: number): number {
  let total = 0
  let weight = 0.5
  let scale = 1
  for (let octave = 0; octave < octaves; octave++) {
    total += weight * noise(x * scale, y * scale)
    weight /= 2
    scale *= 2.1
  }
  return total / (1 - weight * 2)
}

function skyAt(y: number): Colour {
  const t = Math.min(1, y / HORIZON)
  for (let i = 1; i < SKY.length; i++) {
    const [stop, colour] = SKY[i]
    const [lastStop, lastColour] = SKY[i - 1]
    if (t <= stop) return mix(lastColour, colour, smooth((t - lastStop) / (stop - lastStop)))
  }
  return SKY[SKY.length - 1][1]
}

/** Stars thin out as the sky gets lighter. */
function starAt(x: number, y: number): number {
  const cell = 11
  const cellX = Math.floor(x / cell)
  const cellY = Math.floor(y / cell)
  if (hash(cellX, cellY) < 0.56) return 0

  const starX = (cellX + 0.2 + 0.6 * hash(cellX + 3.1, cellY)) * cell
  const starY = (cellY + 0.2 + 0.6 * hash(cellX, cellY + 7.3)) * cell
  const size = 0.3 + 0.65 * hash(cellX + 9.7, cellY + 1.9) ** 3
  const fade = 1 - smooth(y / 104)
  return inside(Math.hypot(x - starX, y - starY) - size) * fade
}

function moonAt(x: number, y: number): number {
  const lit = Math.hypot(x - MOON.x, y - MOON.y) - MOON.radius
  const shadow = Math.hypot(x - MOON.x - 5.5, y - MOON.y + 2.5) - MOON.radius * 0.94
  return inside(Math.max(lit, -shadow))
}

/** Long thin cloud, dark against the sun and lit along its underside. */
function cloudAt(x: number, y: number): number {
  const band = smooth((y - 92) / 20) * (1 - smooth((y - 134) / 18))
  const shape = fractal(x / 62 + 4, y / 7.5, 4)
  return smooth((shape - 0.56) / 0.17) * band
}

function ridgeTop(ridge: (typeof RIDGES)[number], x: number): number {
  const rise = fractal(x / ridge.scale + ridge.seed, ridge.seed, 5)
  return ridge.base + ridge.reach * (1 - 2 * rise)
}

function foreground(x: number): number {
  return 203 + 12 * Math.sin(x / 71 + 3.4) + 3.5 * Math.sin(x / 23 + 1.1) - 0.05 * (x - 160)
}

function capsule(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax
  const dy = by - ay
  const along = clamp01(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy))
  return Math.hypot(x - (ax + dx * along), y - (ay + dy * along))
}

function mastAt(x: number, y: number): number {
  const { x: cx, foot, tip } = MAST
  let distance = capsule(x, y, cx, tip, cx, foot) - 0.8
  distance = Math.min(distance, capsule(x, y, cx, tip + 9, cx - 15, foot) - 0.65)
  distance = Math.min(distance, capsule(x, y, cx, tip + 9, cx + 15, foot) - 0.65)
  for (let bar = 0; bar < 5; bar++) {
    const barY = tip + 22 + bar * 13
    const reach = ((barY - tip - 9) / (foot - tip - 9)) * 15
    distance = Math.min(distance, capsule(x, y, cx - reach, barY, cx + reach, barY) - 0.5)
  }
  return inside(distance)
}

/** The signal leaving the mast, in rings that fade with distance. */
function wavesAt(x: number, y: number): number {
  const distance = Math.hypot(x - MAST.x, y - MAST.tip)
  const angle = Math.atan2(y - MAST.tip, x - MAST.x)
  const facing = smooth((0.8 - Math.abs(angle + 0.12)) / 0.4)
  let glow = 0
  for (let ring = 1; ring <= WAVE_RINGS; ring++) {
    const radius = ring * 17
    glow += inside(Math.abs(distance - radius) - 0.8) * (1 - (ring - 1) / WAVE_RINGS) ** 1.4
  }
  return glow * facing
}

/** Someone waving back from the hill, the last thing to arrive. */
function figureAt(x: number, y: number): number {
  const fx = FIGURE_X
  const fy = foreground(fx) + 0.5
  let distance = capsule(x, y, fx, fy - 11, fx, fy - 5) - 2.6
  distance = Math.min(distance, Math.hypot(x - fx, y - (fy - 17)) - 2.9)
  distance = Math.min(distance, capsule(x, y, fx - 1.4, fy - 4, fx - 2.4, fy + 1) - 1)
  distance = Math.min(distance, capsule(x, y, fx + 1.4, fy - 4, fx + 2.4, fy + 1) - 1)
  distance = Math.min(distance, capsule(x, y, fx - 2, fy - 12, fx - 6, fy - 7) - 0.9)
  distance = Math.min(distance, capsule(x, y, fx + 2, fy - 12, fx + 8, fy - 21) - 0.9)
  return inside(distance)
}

function cabinAt(x: number, y: number): number {
  const { x: cx, y: cy, width, height } = CABIN
  const wall = Math.max(Math.abs(x - cx) - width / 2, Math.abs(y - cy) - height / 2)
  const eaves = cy - height / 2
  const roof = Math.max(y - eaves, eaves - 7 + Math.abs(x - cx) * 0.62 - y)
  return inside(Math.min(wall, roof))
}

function windowAt(x: number, y: number): number {
  const { x: cx, y: cy } = CABIN
  return inside(Math.max(Math.abs(x - cx - 2) - 2.6, Math.abs(y - cy - 0.5) - 2.1))
}

function shade(x: number, y: number): Colour {
  const fromSun = Math.hypot(x - SUN.x, (y - SUN.y) * 1.25)
  const nearSun = Math.exp(-fromSun / 88)

  let colour = skyAt(y)
  colour = screen(colour, WHITE, 0.9 * starAt(x, y))
  colour = screen(colour, [255, 244, 214], moonAt(x, y))
  colour = screen(colour, AMBER, 0.95 * nearSun * smooth((y - 34) / 90))

  // Soft all the way in: white at the heart, amber at the edge, no hard rim.
  const heart = Math.hypot(x - SUN.x, y - SUN.y) / SUN.radius
  colour = screen(colour, AMBER, 0.7 * (1 - smooth((heart - 1) / 1.1)))
  colour = mix(
    colour,
    mix([255, 253, 240], [255, 196, 92], heart ** 2),
    1 - smooth((heart - 0.92) / 0.2),
  )

  const cloud = cloudAt(x, y)
  const cloudLight = screen([22, 32, 54], AMBER, 0.15 + 0.85 * nearSun ** 1.4)
  colour = mix(colour, cloudLight, 0.9 * cloud)

  colour = screen(colour, WHITE, 0.62 * wavesAt(x, y))

  for (const ridge of RIDGES) {
    const top = ridgeTop(ridge, x)
    const haze = mix([116, 96, 92], [255, 176, 84], nearSun * 1.5)
    const body = mix(haze, [10, 22, 36], ridge.depth)
    // Mist gathers in the valley, so each hill fades towards the one in front.
    const misted = mix(body, haze, (1 - ridge.depth) * 0.62 * smooth((y - top) / 34))
    colour = mix(colour, misted, inside(top - y))
  }

  colour = mix(colour, INK, mastAt(x, y))
  colour = screen(colour, [255, 66, 40], inside(Math.hypot(x - MAST.x, y - MAST.tip) - 2.1))
  colour = screen(
    colour,
    [255, 66, 40],
    0.35 * smooth(1 - Math.hypot(x - MAST.x, y - MAST.tip) / 9),
  )

  const near = foreground(x)
  const ground = mix([11, 16, 22], INK, (y - near) / 22)
  colour = mix(colour, ground, inside(near - y))
  // The last of the sun catches the top of the hill.
  colour = screen(colour, AMBER, 0.5 * nearSun * inside(Math.abs(y - near - 0.6) - 0.5))

  colour = mix(colour, INK, figureAt(x, y))
  colour = mix(colour, [6, 7, 9], cabinAt(x, y))
  const fromWindow = Math.hypot(x - CABIN.x - 2, y - CABIN.y - 0.5)
  colour = screen(colour, AMBER, 0.3 * smooth(1 - fromWindow / 15))
  colour = mix(colour, [255, 196, 96], windowAt(x, y))

  return colour
}

/** Draws the built-in picture from maths alone, so it needs no image file. */
export function samplePicture(): RgbaImage {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4)

  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const [red, green, blue] = shade(x + 0.5, y + 0.5)
      const i = (y * WIDTH + x) * 4
      data[i] = red
      data[i + 1] = green
      data[i + 2] = blue
      data[i + 3] = 255
    }
  }

  return { width: WIDTH, height: HEIGHT, data }
}
