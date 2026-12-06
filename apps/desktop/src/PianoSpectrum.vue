<script setup lang="ts">
import { onMounted, onBeforeUnmount, shallowRef } from "vue";
import { readSpectrum } from "@momo/audio-engine";

defineProps<{ beams: { pitch: number; x: number }[] }>();

// A quiet ribbon behind the analyser. Only the bars represent sound levels.
function strand(t: number) {
  const bend = Math.sin(Math.PI * t);
  return [
    `M -40 ${61 + t * 30}`,
    `C 74 ${98 - 36 * t}, ${98 + t * 40} ${-10 + t * 98}, 222 ${56 + 16 * t}`,
    `S 365 ${88 - t * 90}, 450 ${40 + t * 32 - bend * 12}`,
    `S 555 ${116 - t * 86}, 635 ${57 - t * 28}`,
    `S 746 ${-10 + t * 128}, 820 ${52 + t * 11}`,
    `S 942 ${80 - t * 65}, 1000 ${42 + t * 40}`,
  ].join(" ");
}
const ribbons = Array.from({ length: 35 }, (_, i) => strand(i / 34));
const stars = Array.from({ length: 74 }, (_, i) => ({
  x: (293 * i + 13 * i * i) % 959,
  y: (53 * i + 17 * i * i) % 89 + 7,
  r: i % 6 === 0 ? 1.25 : 0.68,
}));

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
    :class="{ sounding: levels.some(level => level > 8) }"
    viewBox="0 0 960 100"
    preserveAspectRatio="none"
    role="img"
    aria-label="演奏实时频谱"
  >
    <defs>
      <linearGradient id="piano-frequency-ink" x1="0" y1="0" x2="960" y2="0" gradientUnits="userSpaceOnUse">
        <stop stop-color="#52ffd8" />
        <stop offset=".25" stop-color="#4ce4ff" />
        <stop offset=".47" stop-color="#7f9fff" />
        <stop offset=".7" stop-color="#bc83ff" />
        <stop offset="1" stop-color="#ff82cd" />
      </linearGradient>
      <linearGradient id="piano-ray" x1="0" y1="1" x2="0" y2="0">
        <stop stop-color="#b8fff9" />
        <stop offset=".32" stop-color="#46f4de" stop-opacity=".5" />
        <stop offset="1" stop-color="#53eee3" stop-opacity="0" />
      </linearGradient>
    </defs>
    <g v-once fill="url(#piano-frequency-ink)" opacity=".8">
      <circle v-for="(star, i) in stars" :key="i" v-bind="star" />
    </g>
    <g v-once class="ribbons" fill="none" stroke="url(#piano-frequency-ink)">
      <path :d="ribbons[0]" stroke-width="6" opacity=".35" class="halo" />
      <path v-for="(d, i) in ribbons" :key="i" :d="d"
        :stroke-width="i === 0 || i === 34 ? 1.45 : .7"
        :opacity="i === 0 ? .95 : i === 34 ? .72 : .18 + .31 * Math.abs(i - 17) / 17" />
    </g>
    <g fill="url(#piano-frequency-ink)">
      <rect
        v-for="(level, i) in levels"
        :key="i"
        :x="i * 10 + 1"
        :y="99 - (level / 255) * 94"
        width="7.5"
        rx="2"
        :height="1 + (level / 255) * 94"
        :opacity="level ? 1 : 0.22"
      />
    </g>
    <g v-for="beam in beams" :key="beam.pitch" :transform="`translate(${beam.x * 960}, 0)`">
      <path d="M-12 100 L-5 3 H5 L12 100 Z" fill="url(#piano-ray)" opacity=".72" />
      <path d="M-1.6 100 L-.6 3 H.6 L1.6 100 Z" fill="url(#piano-ray)" />
      <ellipse cy="99" rx="8" ry="2" fill="#d4ffff" />
    </g>
  </svg>
</template>
<style scoped>
.halo { filter: blur(5px) }
.ribbons { transform-origin: center; }
.sounding .ribbons { opacity: .45 }
@media (prefers-reduced-motion: no-preference) {
  .ribbons { animation: tide 9s ease-in-out infinite alternate; transition: opacity .35s }
  @keyframes tide {
    from { transform: translateX(-1.5%) scaleY(.86) }
    to { transform: translateX(1.5%) scaleY(1.1) }
  }
}
</style>
