<script setup lang="ts">
import { onMounted, onBeforeUnmount, shallowRef } from "vue";
import { readSpectrum } from "@momo/audio-engine";

const bands = new Uint8Array(96);
const levels = shallowRef(bands.slice());
let frame = 0;
let last = -Infinity;
function update(time: number) {
  if (time - last >= 32) {
    readSpectrum(bands);
    if (bands.some((value, i) => value !== levels.value[i]))
      levels.value = bands.slice();
    last = time;
  }
  frame = requestAnimationFrame(update);
}
onMounted(() => {
  frame = requestAnimationFrame(update);
});
onBeforeUnmount(() => cancelAnimationFrame(frame));
</script>
<template>
  <svg
    class="piano-spectrum"
    viewBox="0 0 960 100"
    preserveAspectRatio="none"
    role="img"
    aria-label="演奏实时频谱"
  >
    <defs>
      <linearGradient
        id="piano-frequency-ink"
        x1="0"
        y1="100"
        x2="0"
        y2="0"
        gradientUnits="userSpaceOnUse"
      >
        <stop stop-color="#f3eefc" />
        <stop offset=".24" stop-color="#df9bef" />
        <stop offset=".62" stop-color="#ff8cb2" />
        <stop offset="1" stop-color="#ff496e" />
      </linearGradient>
    </defs>
    <g fill="url(#piano-frequency-ink)">
      <rect
        v-for="(level, i) in levels"
        :key="i"
        :x="i * 10 + 1"
        :y="99 - (level / 255) * 94"
        width="7.5"
        :height="1 + (level / 255) * 94"
        :opacity="level ? 1 : 0.22"
      />
    </g>
  </svg>
</template>
