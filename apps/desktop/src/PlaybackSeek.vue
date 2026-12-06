<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { clockLabel } from "@momo/music-core/mood";

const props = defineProps<{ position:number; duration:number; disabled?:boolean; label?:string }>();
const emit = defineEmits<{ seek:[seconds:number] }>();
const draft = ref<number>();
const at = computed(() => Math.max(0, Math.min(props.duration, draft.value ?? props.position)));
const total = computed(() => Math.max(.01, props.duration));
watch(() => props.duration, () => draft.value = undefined);
function seek(event: Event) {
  const value = (event.target as HTMLInputElement).valueAsNumber;
  draft.value = undefined;
  emit("seek", Math.min(value, Math.max(0, props.duration - .05)));
}
</script>
<template>
  <div class="playback-seek">
    <div class="seek-track" :class="{ 'with-overview': $slots.overview }">
      <div v-if="$slots.overview" class="seek-overview">
        <slot name="overview" :fraction="at / total" />
      </div>
      <input type="range" min="0" :max="total" step=".01" :value="at" :disabled="disabled || !duration"
        :aria-label="label || '播放进度'" :aria-valuetext="clockLabel(at)+' / '+clockLabel(Math.round(duration))"
        :style="{ '--played': (100*at/total)+'%' }" @keydown.stop
        @input="draft=($event.target as HTMLInputElement).valueAsNumber" @change="seek"
        @pointercancel="draft=undefined" @blur="draft=undefined" />
    </div>
    <span>{{ clockLabel(at) }} / {{ clockLabel(Math.round(duration)) }}</span>
  </div>
</template>
<style scoped>
.playback-seek { display:flex; gap:12px; align-items:center; min-width:0; color:var(--muted); }
.playback-seek span { white-space:nowrap; font:12px/1.4 Consolas,monospace; font-variant-numeric:tabular-nums; }
.playback-seek input[type=range] { appearance:none; cursor:pointer; margin:0; padding:0; min-width:30px; flex:1; width:100%; height:28px; background:transparent; border:none; touch-action:pan-y; }
.seek-track { display: contents; }
.seek-track.with-overview { display: flex; position: relative; min-width: 0; flex: 1; }
.seek-overview { position: absolute; inset: 0 6px 11px; pointer-events: none; }
.with-overview input[type=range] { height: 55px; padding-top: 35px; position: relative; }
input::-webkit-slider-runnable-track { height:5px; border-radius:10px; background:linear-gradient(to right,var(--mint) var(--played),#43516a var(--played)); }
input::-webkit-slider-thumb { appearance:none; margin-top:-3.5px; width:12px; height:12px; border-radius:50%; background:var(--mint); box-shadow:0 0 0 3px #72e4de18; }
input:hover::-webkit-slider-thumb,input:focus-visible::-webkit-slider-thumb { box-shadow:0 0 0 5px #72e4de35; }
input:disabled { opacity:.4; cursor:default; }
</style>
