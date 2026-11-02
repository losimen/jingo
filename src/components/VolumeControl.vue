<template>
  <label class="volume">
    <span>Volume</span>
    <input
      v-model.number="level"
      type="range"
      min="0"
      max="100"
      step="1"
      :style="{ '--level': `${level}%` }"
      :aria-valuetext="`${level} percent`"
    />
  </label>
</template>

<script setup lang="ts">
const level = defineModel<number>({ required: true })
</script>

<style scoped>
.volume {
  display: flex;
  align-items: center;
  gap: 0.8rem;
  width: 100%;
}

input {
  --track: 2.5px;
  --knob: 1.15rem;
  flex: 1;
  min-width: 0;
  height: 2.75rem;
  margin: 0;
  background: transparent;
  cursor: pointer;
  appearance: none;
}

input::-webkit-slider-runnable-track {
  height: var(--track);
  border-radius: 999px;
  background: linear-gradient(
    to right,
    var(--ink) var(--level),
    color-mix(in srgb, var(--ink) 28%, transparent) var(--level)
  );
}

input::-moz-range-track {
  height: var(--track);
  border-radius: 999px;
  background: color-mix(in srgb, var(--ink) 28%, transparent);
}

input::-moz-range-progress {
  height: var(--track);
  border-radius: 999px;
  background: var(--ink);
}

input::-webkit-slider-thumb {
  width: var(--knob);
  height: var(--knob);
  margin-top: calc((var(--track) - var(--knob)) / 2);
  border: 0;
  border-radius: 50%;
  background: var(--ink);
  transition: transform 0.25s var(--spring);
  appearance: none;
}

input::-moz-range-thumb {
  width: var(--knob);
  height: var(--knob);
  border: 0;
  border-radius: 50%;
  background: var(--ink);
}

input:active::-webkit-slider-thumb {
  transform: scale(1.2);
}

input:focus-visible {
  outline: 2.5px solid var(--ink);
  outline-offset: 2px;
  border-radius: 999px;
}
</style>
