<template>
  <div class="page" :class="{ open, live, dark }">
    <PictureFrame ref="frame" class="stage" :lit="dark" />

    <SignalLine
      ref="signal"
      :open="open"
      :dark="dark"
      :stage="stageElement"
      :picture="frame?.canvas ?? null"
      :anchor="baseline"
      :riders="letters"
      @scan="frame?.reveal($event)"
    />

    <a class="pill back" href="/">Back to the crowd</a>
    <p class="mark" aria-hidden="true">jingo</p>

    <main class="desk">
      <header class="welcome">
        <h1 aria-label="jingo">
          <span
            v-for="(letter, i) in 'jingo'"
            :key="i"
            :ref="(element) => keepLetter(element, i)"
            aria-hidden="true"
            >{{ letter }}</span
          ><i ref="baseline"></i>
        </h1>
        <div class="pitch">
          <p class="lead">This line is a picture.</p>
          <p class="sub">
            Robot 36, a real SSTV mode. Press play and its sound paints it back, row by row.
          </p>
        </div>
      </header>

      <section class="controls" aria-label="Signal">
        <p class="status">
          <span aria-live="polite">{{ message }}</span>
          <span v-if="counter" aria-hidden="true">{{ `, ${counter}` }}</span>
        </p>
        <button class="pill play" type="button" @click="togglePlay">{{ playLabel }}</button>
        <VolumeControl v-model="volume" class="level" />
      </section>

      <nav class="tools" aria-label="More">
        <button class="tool" type="button" @click="pictureInput?.click()">
          <canvas
            v-show="ownPicture"
            ref="thumbnail"
            class="thumbnail"
            :width="WIDTH"
            :height="HEIGHT"
            role="img"
            aria-label="Your picture"
          ></canvas>
          Send my picture
        </button>
        <button class="tool" type="button" @click="audioInput?.click()">Decode a file</button>
        <button class="tool" type="button" @click="toggleMic">Use the mic</button>
        <button class="tool" type="button" @click="saveWav">Save as WAV</button>
      </nav>

      <input ref="pictureInput" type="file" accept="image/*" hidden @change="choosePicture" />
      <input
        ref="audioInput"
        type="file"
        accept="audio/*,.wav,.mp3,.m4a,.ogg,.flac"
        hidden
        @change="chooseAudio"
      />
    </main>
  </div>
</template>

<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
  type ComponentPublicInstance,
} from 'vue'

import { microphoneProblem, openMicrophone, type Microphone } from './audio/microphone'
import { PitchHistory, signalShape } from './audio/pitch'
import { DEFAULT_VOLUME, SignalPlayer } from './audio/player'
import PictureFrame from './components/PictureFrame.vue'
import SignalLine from './components/SignalLine.vue'
import VolumeControl from './components/VolumeControl.vue'
import { pictureFromFile } from './picture'
import { Robot36Decoder } from './sstv/decoder'
import { encodeRobot36 } from './sstv/encoder'
import { compareImages, type RgbaImage } from './sstv/image'
import { HEIGHT, WIDTH } from './sstv/robot36'
import { samplePicture } from './sstv/samplePicture'
import { encodeWav } from './sstv/wav'

type Activity = 'idle' | 'playing' | 'reading' | 'listening'

const INTRO = '36 seconds. It sounds harsh, so it starts quiet.'
/** How long the finished picture holds the dark room before the lights come back. */
const HOLD_MS = 2600
const READ_SPEED = 8
const MAX_READ_S = 0.25
const WAV_RATE = 44_100
const MIC_HISTORY = 4096
const MIC_MESSAGES = {
  unavailable: 'This browser cannot open the mic here.',
  blocked: 'The mic is blocked. Allow it in your browser, then try again.',
  missing: 'No mic found on this device.',
}

const frame = ref<InstanceType<typeof PictureFrame> | null>(null)
const signal = ref<InstanceType<typeof SignalLine> | null>(null)
const baseline = ref<HTMLElement | null>(null)
const letters = shallowRef<HTMLElement[]>([])
const thumbnail = ref<HTMLCanvasElement | null>(null)
const pictureInput = ref<HTMLInputElement | null>(null)
const audioInput = ref<HTMLInputElement | null>(null)

const picture = shallowRef<RgbaImage | null>(null)
const activity = ref<Activity>('idle')
const volume = ref(DEFAULT_VOLUME)
const message = ref(INTRO)
const hasPicture = ref(false)
const played = ref(false)
const ownPicture = ref(false)
const dark = ref(false)
const counter = ref('')

const live = computed(() => activity.value !== 'idle')
const open = computed(() => live.value || hasPicture.value)
const stageElement = computed(() => frame.value?.root ?? null)
const playLabel = computed(() => {
  if (live.value) return 'Stop'
  return played.value ? 'Play it again' : 'Play the signal'
})

const received = new Uint8ClampedArray(WIDTH * HEIGHT * 4)
const signals = new Map<number, Float32Array>()

let player: SignalPlayer | null = null
let decoder: Robot36Decoder | null = null
let history: PitchHistory | null = null
let microphone: Microphone | null = null
let pump = 0
let session = 0
let lightsUp = 0
let rows = 0
let waiting = false

onMounted(() => {
  // Waits for the first paint, so the page appears before the picture is drawn.
  requestAnimationFrame(() => setTimeout(() => (picture.value = samplePicture())))
})

watch(picture, (next) => {
  signals.clear()
  if (!next) return
  signal.value?.setShape(signalShape(next))
  const context = thumbnail.value?.getContext('2d')
  context?.putImageData(new ImageData(new Uint8ClampedArray(next.data), WIDTH, HEIGHT), 0, 0)
})

watch(volume, (next) => player?.setVolume(next))

watch(dark, (next) => {
  document.documentElement.classList.toggle('dark', next)
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', next ? '#0d0d0d' : '#ffffff')
})

onBeforeUnmount(() => {
  stopEverything()
  dark.value = false
})

function keepLetter(element: Element | ComponentPublicInstance | null, i: number): void {
  if (element instanceof HTMLElement) letters.value[i] = element
}

function currentPicture(): RgbaImage {
  return (picture.value ??= samplePicture())
}

function signalFor(sampleRate: number): Float32Array {
  let signal = signals.get(sampleRate)
  if (!signal) {
    signal = encodeRobot36(currentPicture(), sampleRate)
    signals.set(sampleRate, signal)
  }
  return signal
}

function startReception(sampleRate: number, onEnd: (lines: number, complete: boolean) => void) {
  history = new PitchHistory(sampleRate)
  waiting = true
  decoder = new Robot36Decoder(sampleRate, {
    onStart: beginPicture,
    onLine(y, rgba) {
      received.set(rgba, y * WIDTH * 4)
      frame.value?.paintRow(y, rgba)
      rows = Math.max(rows, y + 1)
    },
    onEnd({ lines, complete }) {
      waiting = false
      frame.value?.reveal(rows / HEIGHT)
      onEnd(lines, complete)
    },
  })
}

function beginPicture(): void {
  frame.value?.clear()
  received.fill(0)
  rows = 0
  hasPicture.value = true
  message.value = 'Receiving'
}

function listen(samples: Float32Array): void {
  decoder?.push(samples)
  history?.push(samples)
}

/** Shows the latest sound on the line, and where the decoder has got to. */
function follow(samples: Float32Array, end: number, sampleRate: number): void {
  const position = decoder?.position ?? null
  signal.value?.hear({ samples, end, sampleRate, history, position, waiting })
  counter.value = position === null ? '' : `line ${Math.floor(position)} of ${HEIGHT}`
}

/** Lets the finished picture hold the dark for a moment, then brings the lights back. */
function endShow(): void {
  clearTimeout(lightsUp)
  lightsUp = window.setTimeout(() => (dark.value = false), HOLD_MS)
}

function lightsDown(): void {
  clearTimeout(lightsUp)
  dark.value = true
}

/** The picture the line reads once nothing plays, from what actually came through. */
function keepReceived(): void {
  signal.value?.setShape(
    signalShape({ width: WIDTH, height: HEIGHT, data: new Uint8ClampedArray(received) }),
  )
}

function startPump(step: () => void): void {
  const tick = () => {
    pump = requestAnimationFrame(tick)
    step()
  }
  pump = requestAnimationFrame(tick)
}

/** Ends whatever is running, leaving any picture in the frame. */
function stopEverything(): void {
  session++
  cancelAnimationFrame(pump)
  player?.stop()
  microphone?.stop()
  microphone = null
  decoder = null
  history = null
  waiting = false
  signal.value?.quiet()
  frame.value?.reveal(rows / HEIGHT)
  counter.value = ''
  activity.value = 'idle'
  clearTimeout(lightsUp)
  dark.value = false
}

function togglePlay(): void {
  if (live.value) {
    const wasListening = activity.value === 'listening'
    stopEverything()
    message.value = wasListening ? 'Stopped listening.' : 'Stopped.'
  } else {
    void play()
  }
}

async function play(): Promise<void> {
  stopEverything()
  const mine = session
  player ??= new SignalPlayer()
  player.setVolume(volume.value)
  await player.wake()
  if (mine !== session) return

  const { sampleRate } = player
  const sent = currentPicture()
  const sound = signalFor(sampleRate)

  activity.value = 'playing'
  played.value = true
  message.value = 'Tuning in'
  lightsDown()

  startReception(sampleRate, (lines, complete) => {
    if (complete) {
      const { percent } = compareImages(sent, { width: WIDTH, height: HEIGHT, data: received })
      message.value = `Received. ${percent.toFixed(1)}% like the original.`
    } else {
      message.value = `The signal stopped after ${lines} lines.`
    }
  })

  let fed = 0
  const feed = (upTo: number) => {
    if (upTo > fed) {
      listen(sound.subarray(fed, upTo))
      fed = upTo
    }
  }

  player.play(sound, () => {
    feed(sound.length)
    decoder?.flush()
    stopEverything()
    lightsDown()
    endShow()
  })

  startPump(() => {
    const position = Math.min(player?.playedSamples ?? 0, sound.length)
    feed(position)
    follow(sound, position, sampleRate)
  })
}

async function toggleMic(): Promise<void> {
  if (activity.value === 'listening') {
    stopEverything()
    message.value = 'Stopped listening.'
    return
  }

  stopEverything()
  const mine = session
  activity.value = 'listening'
  message.value = 'Waiting for the mic'
  lightsDown()

  const recent = new Float32Array(MIC_HISTORY * 2)
  let filled = 0
  let sampleRate = 0

  const onSamples = (block: Float32Array) => {
    if (mine !== session || !sampleRate) return
    if (!decoder) {
      startReception(sampleRate, (lines, complete) => {
        message.value = complete
          ? 'Received. Still listening.'
          : `Lost the signal after ${lines} lines. Still listening.`
        if (complete) keepReceived()
      })
    }
    listen(block)

    if (filled + block.length > recent.length) {
      recent.copyWithin(0, filled - MIC_HISTORY, filled)
      filled = MIC_HISTORY
    }
    recent.set(block, filled)
    filled += block.length
  }

  try {
    const opened = await openMicrophone(onSamples)
    if (mine !== session) {
      opened.stop()
      return
    }
    microphone = opened
    sampleRate = opened.sampleRate
    message.value = 'Listening. Play a Robot 36 signal near the mic.'
    startPump(() => {
      if (filled) follow(recent, filled, sampleRate)
    })
  } catch (error) {
    if (mine !== session) return
    stopEverything()
    message.value = MIC_MESSAGES[microphoneProblem(error)]
  }
}

async function choosePicture(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return

  stopEverything()
  try {
    picture.value = await pictureFromFile(file)
    ownPicture.value = true
    played.value = false
    hasPicture.value = false
    message.value = 'Your picture is ready. 36 seconds, and it sounds harsh.'
  } catch {
    message.value = 'That file is not a picture this browser can read.'
  }
}

async function chooseAudio(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return

  stopEverything()
  const mine = session
  activity.value = 'reading'
  message.value = 'Reading the file'
  lightsDown()

  let audio: AudioBuffer
  try {
    const context = new OfflineAudioContext(1, 1, 48_000)
    audio = await context.decodeAudioData(await file.arrayBuffer())
  } catch {
    if (mine !== session) return
    stopEverything()
    message.value = 'That file is not audio this browser can read.'
    return
  }
  if (mine !== session) return

  const samples = audio.getChannelData(0)
  const { sampleRate } = audio
  let found = false
  startReception(sampleRate, (lines, complete) => {
    found = true
    message.value = complete ? 'Decoded.' : `Decoded ${lines} lines before the sound ended.`
    if (complete) keepReceived()
  })

  let fed = 0
  let last = performance.now()
  startPump(() => {
    const now = performance.now()
    const step = Math.min(READ_SPEED * ((now - last) / 1000), MAX_READ_S) * sampleRate
    last = now

    const upTo = Math.min(samples.length, fed + Math.ceil(step))
    listen(samples.subarray(fed, upTo))
    fed = upTo
    follow(samples, fed, sampleRate)

    if (fed >= samples.length) {
      decoder?.flush()
      stopEverything()
      if (found) {
        lightsDown()
        endShow()
      } else {
        message.value = 'No SSTV picture in that sound.'
      }
    }
  })
}

function saveWav(): void {
  const wav = encodeWav(encodeRobot36(currentPicture(), WAV_RATE), WAV_RATE)
  const url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }))

  const link = document.createElement('a')
  link.href = url
  link.download = 'jingo-robot36.wav'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)

  message.value = 'Saved. Any Robot 36 receiver can read it.'
}
</script>

<style scoped>
.page {
  --height: max(100vh, 42rem);
  --gutter: 1rem;
  --stage-height: min(calc(100vw * 0.75), calc(var(--height) * 0.56));
  --stage-width: calc(var(--stage-height) * 4 / 3);
  --stage-top: calc(var(--height) * 0.17);
  --stage-left: calc(50% - var(--stage-width) / 2);
  --title-width: min(var(--stage-width), calc(100vw - 2 * var(--gutter)));
  --title-left: calc(50% - var(--title-width) / 2);
  --title: calc(var(--title-width) / 2.52);
  --title-top: calc(var(--height) * 0.12);
  --tools-height: 6.2rem;
  --controls-bottom: var(--tools-height);
  --pitch-bottom: calc(var(--controls-bottom) + 11.2rem);
  position: relative;
  min-height: var(--height);
  overflow: clip;
  background: var(--ground);
  color: var(--ink);
}

.stage {
  position: absolute;
  z-index: 0;
  top: var(--stage-top);
  left: var(--stage-left);
  width: var(--stage-width);
  height: var(--stage-height);
  opacity: 0;
  transition: opacity 0.6s ease;
}

.open .stage {
  opacity: 1;
}

.back {
  position: absolute;
  z-index: 2;
  top: max(var(--gutter), env(safe-area-inset-top));
  left: var(--gutter);
}

.mark {
  position: absolute;
  z-index: 2;
  top: max(var(--gutter), env(safe-area-inset-top));
  right: var(--gutter);
  margin: 0.2rem 0 0;
  font-family: var(--display);
  font-size: 1.7rem;
  line-height: 1;
  opacity: 0;
  transition: opacity 0.8s ease;
}

.open .mark {
  opacity: 1;
}

.desk {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
}

.desk > * {
  pointer-events: auto;
}

.welcome {
  transition:
    opacity 0.7s ease,
    visibility 0.7s;
}

.open .welcome {
  visibility: hidden;
  opacity: 0;
}

h1 {
  position: absolute;
  top: var(--title-top);
  left: var(--title-left);
  margin: 0;
  font-family: var(--display);
  font-size: var(--title);
  font-weight: 400;
  line-height: 1;
  white-space: nowrap;
}

h1 span {
  display: inline-block;
  margin-right: 0.03em;
  transform-origin: 50% 86%;
  will-change: transform;
}

/* Sits on the baseline of the title. The line reads its position from here. */
h1 i {
  display: inline-block;
  width: 0;
  height: 0;
}

.pitch {
  position: absolute;
  bottom: var(--pitch-bottom);
  left: var(--title-left);
  width: var(--title-width);
}

.lead {
  margin: 0;
  font-family: var(--display);
  font-size: clamp(1.9rem, 4vw, 3.3rem);
  line-height: 1.08;
  text-wrap: balance;
}

.sub {
  margin: 0.5rem 0 0;
  font-size: clamp(1.15rem, 1.5vw, 1.4rem);
  line-height: 1.26;
  text-wrap: pretty;
}

.controls {
  position: absolute;
  right: var(--gutter);
  bottom: var(--controls-bottom);
  left: var(--gutter);
  display: grid;
  gap: 0.5rem;
}

.status {
  min-height: 1.4em;
  margin: 0;
  font-style: italic;
  line-height: 1.26;
  font-variant-numeric: tabular-nums lining-nums;
  text-wrap: pretty;
}

.play {
  min-height: 5rem;
  padding: 0.7rem 2.2rem 0.85rem;
  border-color: var(--ink);
  background: var(--ink);
  color: var(--ground);
  font-family: var(--display);
  font-size: 2rem;
  transition:
    min-height 0.7s var(--slow),
    font-size 0.7s var(--slow),
    transform 0.3s var(--spring);
}

@media (hover: hover) {
  .play:hover {
    background: var(--ground);
    color: var(--ink);
  }
}

.live .play,
.open .play {
  min-height: 3rem;
  font-size: 1.2rem;
}

.live .play {
  background: transparent;
  color: var(--ink);
  opacity: 0.72;
}

@media (hover: hover) {
  .live .play:hover {
    background: transparent;
    color: var(--ink);
    opacity: 1;
  }
}

.tools {
  position: absolute;
  right: var(--gutter);
  bottom: max(0.4rem, env(safe-area-inset-bottom));
  left: var(--gutter);
  display: grid;
  grid-template-columns: repeat(2, max-content);
  gap: 0 2rem;
  transition:
    opacity 0.6s ease,
    visibility 0.6s;
}

.dark .tools {
  visibility: hidden;
  opacity: 0;
}

.tool {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 2.75rem;
  padding: 0;
  border: 0;
  background: none;
  color: var(--ink);
  font: inherit;
  font-size: 1rem;
  cursor: pointer;
  text-decoration: underline;
  text-decoration-thickness: 1px;
  text-decoration-color: color-mix(in srgb, var(--ink) 30%, transparent);
  text-underline-offset: 0.22em;
}

.tool:focus-visible {
  outline: 2.5px solid var(--ink);
  outline-offset: 3px;
}

@media (hover: hover) {
  .tool:hover {
    text-decoration-color: var(--ink);
  }
}

.thumbnail {
  flex: none;
  width: 2.4rem;
  height: 1.8rem;
}

@supports (height: 100svh) {
  .page {
    --height: max(100svh, 42rem);
  }
}

@media (min-width: 40rem) and (max-width: 71.99rem) {
  .controls {
    right: auto;
    left: var(--title-left);
    width: min(26rem, var(--title-width));
  }

  .tools {
    left: var(--title-left);
  }
}

@media (min-width: 72rem) {
  .page {
    --gutter: 1.5rem;
    --side: 15rem;
    --stage-height: min(
      calc(var(--height) - 4.25rem - 5.5rem),
      calc((100vw - 2 * var(--side)) * 0.75)
    );
    --stage-top: max(4.25rem, calc((var(--height) - var(--stage-height)) / 2 - 1rem));
    --stage-bottom: calc(var(--height) - var(--stage-top) - var(--stage-height));
    --title-top: calc(var(--stage-top) + 0.4rem);
    --controls-bottom: var(--stage-bottom);
    --pitch-bottom: var(--stage-bottom);
  }

  .controls {
    right: var(--gutter);
    bottom: var(--stage-bottom);
    left: auto;
    width: 23rem;
    transition: width 0.7s var(--slow);
  }

  .open .controls {
    width: calc(var(--side) - 2 * var(--gutter));
  }

  .tools {
    right: auto;
    bottom: var(--stage-bottom);
    grid-template-columns: max-content;
    gap: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  h1 span {
    will-change: auto;
  }
}
</style>
