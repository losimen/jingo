<template>
  <figure ref="root" class="frame" :class="{ lit }">
    <canvas ref="glow" class="glow" :width="GLOW_WIDTH" :height="GLOW_HEIGHT"></canvas>
    <canvas
      ref="canvas"
      class="picture"
      :width="WIDTH"
      :height="HEIGHT"
      role="img"
      aria-label="The picture decoded from the sound"
    ></canvas>
  </figure>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'

import { HEIGHT, WIDTH } from '@/sstv/robot36'
import { EDGE_COLUMNS } from './picture'

defineProps<{
  /** The room is dark, so the picture lights it. */
  lit: boolean
}>()

const GLOW_WIDTH = 32
const GLOW_HEIGHT = 24
const shownShare = (WIDTH - EDGE_COLUMNS) / WIDTH

const root = ref<HTMLElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
const glow = ref<HTMLCanvasElement | null>(null)

let context: CanvasRenderingContext2D | null = null
let glowContext: CanvasRenderingContext2D | null = null
let rowImage: ImageData | null = null

onMounted(() => {
  context = canvas.value?.getContext('2d') ?? null
  glowContext = glow.value?.getContext('2d') ?? null
  rowImage = context?.createImageData(WIDTH, 1) ?? null
  reveal(0)
})

function clear(): void {
  context?.clearRect(0, 0, WIDTH, HEIGHT)
  glowContext?.clearRect(0, 0, GLOW_WIDTH, GLOW_HEIGHT)
}

function paintRow(y: number, rgba: Uint8ClampedArray): void {
  if (!context || !rowImage) return
  rowImage.data.set(rgba)
  context.putImageData(rowImage, 0, y)

  if (glowContext && canvas.value) {
    glowContext.clearRect(0, 0, GLOW_WIDTH, GLOW_HEIGHT)
    glowContext.drawImage(canvas.value, 0, 0, GLOW_WIDTH, GLOW_HEIGHT)
  }
}

/** Shows the picture down to the line. Rows only ever land ahead of this edge. */
function reveal(share: number): void {
  const hidden = 100 * (1 - Math.min(1, Math.max(0, share)))
  const side = (100 * EDGE_COLUMNS) / WIDTH
  if (canvas.value) {
    canvas.value.style.clipPath = `inset(0 ${side.toFixed(3)}% ${hidden.toFixed(3)}% 0)`
  }
}

defineExpose({ clear, paintRow, reveal, root, canvas })
</script>

<style scoped>
.frame {
  --shown: v-bind(shownShare);
  position: relative;
  margin: 0;
  pointer-events: none;
}

/* Runs a little past the frame, and the clip above trims what runs past. */
.picture {
  position: relative;
  display: block;
  width: calc(100% / var(--shown));
  height: 100%;
}

/* The decoded picture itself, blurred: this is the light it throws on the room. */
.glow {
  position: absolute;
  top: -3%;
  left: -24%;
  width: 148%;
  height: 106%;
  opacity: 0;
  filter: blur(4.5rem) saturate(1.3);
  transition: opacity 0.7s ease;
}

/* Waits for the room to go dark first: on a bright wall this light would only look like a stain. */
.lit .glow {
  opacity: 0.55;
  transition: opacity 1.4s ease 1.3s;
}
</style>
