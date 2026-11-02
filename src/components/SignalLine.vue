<template>
  <canvas ref="canvas" class="line" aria-hidden="true"></canvas>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { LINE_POINTS, type PitchHistory } from '@/audio/pitch'
import { HEIGHT, LINE_MS, LINE_OFFSET_MS, MS, WIDTH } from '@/sstv/robot36'
import { EDGE_COLUMNS } from './picture'

export interface Sound {
  samples: Float32Array
  end: number
  sampleRate: number
  history: PitchHistory | null
  /** The line being received, or null while no picture is coming in. */
  position: number | null
  /** No picture yet, but one is expected, so the line waits at the top of the stage. */
  waiting: boolean
}

const props = defineProps<{
  /** A picture is on stage, so the line works there instead of under the title. */
  open: boolean
  dark: boolean
  stage: HTMLElement | null
  /** The decoded rows, which the line uncovers as it passes. */
  picture: HTMLCanvasElement | null
  /** Where the line sits under the title. */
  anchor: HTMLElement | null
  /** Letters that float on the line. */
  riders: HTMLElement[]
}>()

const emit = defineEmits<{
  /** How much of the stage is fully above the line, from 0 to 1. */
  scan: [share: number]
}>()

/** Pixels across the page per point of the line. Finer costs more and shows nothing new. */
const STEP = 2.5
/** Real stretches of the sound drawn around the line, as a plucked string blurs. */
const THREADS = 4
/** Seconds for one slow read down the picture and back, with nothing playing. */
const READ_S = 260
const FIRST_ROW = 128
const QUIET_ROW = 132
/** The line flattens over this many rows at each end, so the first and last rows land true. */
const FLATTEN_ROWS = 26
const SETTLE_S = 0.9
const LIVE_SETTLE_S = 0.1
const MOVE_S = 0.38
const SCAN_S = 0.05
const LIGHT_S = 0.55
const RIDE_S = 0.8
const REST_GAP = 18
const EDGE_SEAM = 2
/** Widths and strengths of the light around the line, soft enough to show no edge. */
const GLOW = [
  [22, 0.025],
  [15, 0.04],
  [9, 0.07],
  [5, 0.22],
]
const INK = [13, 13, 13]
const AMBER = [255, 173, 56]
const HOT = [255, 240, 214]

const canvas = ref<HTMLCanvasElement | null>(null)
const shown = new Float32Array(LINE_POINTS)
const target = new Float32Array(LINE_POINTS)

const calm = window.matchMedia('(prefers-reduced-motion: reduce)')

interface Rider {
  element: HTMLElement
  from: number
  to: number
  y: number
  tilt: number
}

let frame = 0
let resize: ResizeObserver | null = null
let width = 0
let height = 0
let xs = new Float32Array(0)
let ys = new Float32Array(0)
let box = { left: 0, top: 0, width: 0, height: 0 }
let rest = 0
let shape: Float32Array | null = null
let sound: Sound | null = null
let scanned: number | null = null
let scanY = 0
let baseline = -1
let reach = 0
let grip = 1
let lockGap = 0
let light = 0
let live = 0
let lastTime = 0
let dirtyTop = 0
let dirtyBottom = 0
let floating: Rider[] = []

const readSpan = (HEIGHT - 12) / 2
const startPhase = Math.asin((FIRST_ROW - readSpan) / readSpan)

function ease(rate: number, seconds: number): number {
  return 1 - Math.exp(-rate / seconds)
}

function smooth(t: number): number {
  const x = Math.min(1, Math.max(0, t))
  return x * x * (3 - 2 * x)
}

function colour(from: number[], to: number[], amount: number, alpha = 1): string {
  const [r, g, b] = from.map((value, i) => Math.round(value + (to[i] - value) * amount))
  return `rgb(${r} ${g} ${b} / ${alpha})`
}

/** What the line should look like now: the sound if there is any, or a slow silent read. */
function readTarget(time: number): void {
  if (sound?.history && sound.position !== null && sound.position >= 2) {
    sound.history.readLine(sound.position % 1, target)
    return
  }
  if (sound || !shape) {
    target.fill(0)
    return
  }

  const row = calm.matches
    ? QUIET_ROW
    : readSpan + readSpan * Math.sin((time / 1000 / READ_S) * Math.PI * 2 + startPhase)
  const upper = Math.floor(row)
  const blend = row - upper
  const a = upper * LINE_POINTS
  const b = Math.min(HEIGHT - 1, upper + 2) * LINE_POINTS
  for (let i = 0; i < LINE_POINTS; i++) {
    target[i] = shape[a + i] + (shape[b + i] - shape[a + i]) * blend
  }
}

/** The line runs on past the picture: sync to its left, colour to its right, then round again. */
function heightAt(x: number): number {
  const across = box.width ? (x - box.left) / box.width : x / width
  const ms = LINE_OFFSET_MS.luma + across * MS.luma
  const place = (((ms / LINE_MS) % 1) + 1) % 1
  const at = place * LINE_POINTS
  const left = Math.floor(at) % LINE_POINTS
  const right = (left + 1) % LINE_POINTS
  return shown[left] + (shown[right] - shown[left]) * (at - Math.floor(at))
}

/** On stage the line never hangs past the last decoded row, so it only uncovers real rows. */
function lineAt(x: number): number {
  const y = baseline + heightAt(x) * reach * grip
  const onStage = scanned !== null && x >= box.left && x <= box.left + box.width
  return onStage ? Math.min(y, scanY) : y
}

/**
 * Real stretches of the last moments of sound, one after another, each lined up on a zero
 * crossing in the middle of the page, as an oscilloscope lines up its trace.
 */
function drawThreads(context: CanvasRenderingContext2D): void {
  if (!sound || live < 0.02) return
  const { samples, end, sampleRate } = sound
  // Scaled to the page, so a phone sees as many waves as a laptop does, only smaller.
  const pixelsPerMs = Math.min(30, Math.max(16, width / 48))
  const threadReach = Math.min(11, Math.max(6, width / 130))
  const perPixel = sampleRate / 1000 / pixelsPerMs
  const span = Math.ceil(width * perPixel)
  const middle = span >> 1
  const search = Math.round(sampleRate / 800)

  context.strokeStyle = colour(AMBER, HOT, 0.4, 0.34 * light * live)
  context.lineWidth = 1
  for (let thread = 0; thread < THREADS; thread++) {
    const earliest = end - span * (thread + 1) - search
    if (earliest < 1) return

    let start = earliest
    for (let i = earliest + middle; i < earliest + middle + search; i++) {
      if (samples[i - 1] < 0 && samples[i] >= 0) {
        start = i - middle
        break
      }
    }

    context.beginPath()
    for (let i = 0; i < xs.length; i++) {
      const y = ys[i] + samples[Math.round(start + xs[i] * perPixel)] * threadReach * live
      if (i === 0) context.moveTo(xs[i], y)
      else context.lineTo(xs[i], y)
    }
    context.stroke()
  }
}

function trace(context: CanvasRenderingContext2D): void {
  context.beginPath()
  context.moveTo(xs[0], ys[0])
  for (let i = 1; i < xs.length; i++) context.lineTo(xs[i], ys[i])
}

/** Uncovers the decoded rows between the line's highest point and the last row that landed. */
function drawEdge(context: CanvasRenderingContext2D, highest: number): void {
  if (!props.picture) return
  const left = box.left
  const right = box.left + box.width
  const top = Math.max(box.top, highest - EDGE_SEAM)
  const depth = scanY - top + 1
  if (depth <= 0) return

  context.save()
  context.beginPath()
  context.moveTo(left, top)
  context.lineTo(left, lineAt(left))
  for (let i = 0; i < xs.length; i++) {
    if (xs[i] > left && xs[i] < right) context.lineTo(xs[i], ys[i])
  }
  context.lineTo(right, lineAt(right))
  context.lineTo(right, top)
  context.closePath()
  context.clip()
  context.drawImage(
    props.picture,
    0,
    ((top - box.top) / box.height) * HEIGHT,
    WIDTH - EDGE_COLUMNS,
    (depth / box.height) * HEIGHT,
    left,
    top,
    box.width,
    depth,
  )
  context.restore()
}

function moveRiders(rate: number): void {
  const follow = ease(rate, RIDE_S)
  const still = props.open || calm.matches
  for (const rider of floating) {
    let total = 0
    const points = 8
    for (let i = 0; i < points; i++) {
      total += heightAt(rider.from + ((rider.to - rider.from) * (i + 0.5)) / points)
    }
    const slope = ((heightAt(rider.to) - heightAt(rider.from)) * reach) / (rider.to - rider.from)
    rider.y += ((still ? 0 : (total / points) * reach) - rider.y) * follow
    rider.tilt += ((still ? 0 : Math.atan(slope) * 0.4) - rider.tilt) * follow
    rider.element.style.transform = `translate3d(0, ${rider.y.toFixed(2)}px, 0) rotate(${rider.tilt.toFixed(4)}rad)`
  }
}

function draw(time: number): void {
  frame = requestAnimationFrame(draw)
  const context = canvas.value?.getContext('2d')
  const rate = Math.min(time - lastTime, 80) / 1000
  lastTime = time
  if (!context || !width || !xs.length) return

  const isLive = sound !== null
  readTarget(time)
  const settle = ease(rate, isLive ? LIVE_SETTLE_S : SETTLE_S)
  for (let i = 0; i < LINE_POINTS; i++) shown[i] += (target[i] - shown[i]) * settle

  light += ((props.dark ? 1 : 0) - light) * ease(rate, LIGHT_S)
  live += ((isLive && !calm.matches ? 1 : 0) - live) * ease(rate, MOVE_S)

  const position = sound?.position ?? null
  const waiting = sound?.waiting ?? false
  const working = position !== null || waiting

  const wide = Math.max(box.height * 0.1, 44)
  let goalReach = props.open ? Math.min(46, wide) : Math.min(height * 0.13, 116, width * 0.14)
  if (working) goalReach = calm.matches ? 0 : wide
  reach += (goalReach - reach) * ease(rate, MOVE_S)

  if (position !== null) {
    const row: number =
      scanned === null ? position : scanned + (position - scanned) * ease(rate, SCAN_S)
    scanY = box.top + (row / HEIGHT) * box.height
    grip = smooth(Math.min(row, HEIGHT - row) / FLATTEN_ROWS)
    const goal = scanY - reach * grip
    lockGap = scanned === null ? baseline - goal : lockGap * (1 - ease(rate, MOVE_S))
    baseline = goal + lockGap
    scanned = row
  } else {
    scanned = null
    grip += (1 - grip) * ease(rate, MOVE_S)
    let goal = rest
    if (!props.open) goal = anchorY()
    else if (waiting) goal = box.top
    baseline =
      baseline < 0 || calm.matches ? goal : baseline + (goal - baseline) * ease(rate, MOVE_S)
  }

  let top = Infinity
  let bottom = -Infinity
  let highest = Infinity
  for (let i = 0; i < xs.length; i++) {
    const y = lineAt(xs[i])
    ys[i] = y
    if (y < top) top = y
    if (y > bottom) bottom = y
    if (y < highest && xs[i] >= box.left && xs[i] <= box.left + box.width) highest = y
  }

  if (working) {
    const edge = position === null ? baseline : highest - EDGE_SEAM
    emit('scan', (edge - box.top) / box.height)
  }

  const pad = 28
  context.clearRect(0, dirtyTop, width, dirtyBottom - dirtyTop)
  dirtyTop = Math.floor(top - pad)
  dirtyBottom = Math.ceil(bottom + pad)

  context.lineJoin = 'round'
  context.lineCap = 'round'

  if (position !== null) drawEdge(context, highest)

  if (light > 0.02) {
    context.save()
    context.globalCompositeOperation = 'lighter'
    drawThreads(context)
    trace(context)
    for (const [lineWidth, alpha] of GLOW) {
      context.strokeStyle = colour(AMBER, AMBER, 0, alpha * light)
      context.lineWidth = lineWidth
      context.stroke()
    }
    context.restore()
  }
  trace(context)
  context.strokeStyle = colour(INK, HOT, light)
  context.lineWidth = 2.5 - 0.6 * light
  context.stroke()

  moveRiders(rate)
}

function anchorY(): number {
  if (!props.anchor || !canvas.value) return height * 0.45
  const origin = canvas.value.getBoundingClientRect().top
  return props.anchor.getBoundingClientRect().bottom - origin
}

function measure(): void {
  const element = canvas.value
  if (!element) return
  const origin = element.getBoundingClientRect()

  const ratio = Math.min(window.devicePixelRatio || 1, 2)
  width = element.clientWidth
  height = element.clientHeight
  element.width = Math.round(width * ratio)
  element.height = Math.round(height * ratio)
  element.getContext('2d')?.setTransform(ratio, 0, 0, ratio, 0, 0)
  dirtyTop = 0
  dirtyBottom = height

  const count = Math.ceil(width / STEP) + 1
  if (count !== xs.length) {
    xs = Float32Array.from({ length: count }, (_, i) => i * STEP)
    ys = new Float32Array(count)
  }

  if (props.stage) {
    const stage = props.stage.getBoundingClientRect()
    box = {
      left: stage.left - origin.left,
      top: stage.top - origin.top,
      width: stage.width,
      height: stage.height,
    }
    rest = box.top + box.height + REST_GAP
  }

  floating = props.riders.map((rider) => {
    const known = floating.find((other) => other.element === rider)
    const parent = rider.offsetParent?.getBoundingClientRect()
    const from = rider.offsetLeft + (parent ? parent.left - origin.left : 0)
    return {
      element: rider,
      from,
      to: from + rider.offsetWidth,
      y: known?.y ?? 0,
      tilt: known?.tilt ?? 0,
    }
  })
}

/** Gives the line the picture's own signal to read while nothing is playing. */
function setShape(next: Float32Array | null): void {
  shape = next
}

function hear(next: Sound): void {
  sound = next
}

function quiet(): void {
  sound = null
}

watch(() => [props.stage, props.anchor, props.riders, props.open], measure, { flush: 'post' })

onMounted(() => {
  resize = new ResizeObserver(measure)
  if (canvas.value) resize.observe(canvas.value)
  measure()
  void document.fonts?.ready.then(measure)
  frame = requestAnimationFrame(draw)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(frame)
  resize?.disconnect()
})

defineExpose({ setShape, hear, quiet })
</script>

<style scoped>
.line {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
</style>
