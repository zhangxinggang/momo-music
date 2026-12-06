<script setup lang="ts">
import { computed, ref, onBeforeUnmount, watch } from "vue";
import type { Work } from "@momo/music-core";
import { activeParts, chordPalette, newBand, partNames, type Band, type Part } from "@momo/music-core/arrangement";
import { partLevel, instruments } from "@momo/audio-engine";

const props = defineProps<{ work: Work; playing: boolean; disabled: boolean }>();
const emit = defineEmits<{ change: []; preview: []; sound: [] }>();
const band = computed(() => props.work.mood?.band);
const bar = ref(0);
watch(() => props.work.bars, () => { bar.value = 0; });
const chordBar = computed(() => Math.min(bar.value, (props.work.arrangement?.chords.length ?? 1) - 1));
const palette = computed(() => chordPalette(props.work.key));
const harmonySound = computed({
  get: () => band.value?.sounds?.chords ?? band.value?.harmony,
  set(value) {
    const b = band.value;
    if (!b || !value) return;
    const previous = b.harmony;
    b.harmony = value.includes("guitar") ? "guitar" : "piano";
    if (value === "guitar" || value === "piano") {
      if (b.sounds) delete b.sounds.chords;
    } else (b.sounds ??= {}).chords = value;
    if (previous === b.harmony) emit("sound");
    else emit("change");
  },
});
const padSound = computed({
  get: () => band.value?.sounds?.strings ?? "violin",
  set(value: string) {
    if (!band.value) return;
    (band.value.sounds ??= {}).strings = value;
    emit("sound");
  },
});
function selectMode(mode: Band["mode"]) {
  const mood = props.work.mood!;
  if (!mood.band) mood.band = newBand(mode);
  mood.band.mode = mode;
  delete mood.rhythmSection;
  emit("change");
}
function lock(event: Event) {
  const input = (event.target as HTMLSelectElement).value;
  if (!input) delete band.value!.locks[chordBar.value];
  else band.value!.locks[chordBar.value] = Number(input);
  emit("change");
}
const levels = ref<Partial<Record<Part, number>>>({});
let frame = 0;
function read() {
  if (!band.value) return;
  for (const part of activeParts(band.value)) levels.value[part] = Math.min(100, Math.sqrt(partLevel(part)) * 130);
  frame = requestAnimationFrame(read);
}
watch(() => props.playing, playing => {
  cancelAnimationFrame(frame);
  levels.value = {};
  if (playing) read();
}, { immediate: true });
onBeforeUnmount(() => cancelAnimationFrame(frame));
const modes = [["off", "仅旋律"], ["rhythm", "鼓与贝斯"], ["band", "流行乐队"]] as const;
</script>
<template>
  <section class="arranger">
    <div class="title"><strong>伴奏编排</strong>
      <button type="button" class="audition" :disabled="disabled" @click="emit('preview')">{{ playing ? "■ 停止" : "▶ 试听两小节" }}</button>
    </div>
    <div class="modes" role="group" aria-label="伴奏模式">
      <button type="button" v-for="[id, name] in modes" :key="id" @click="selectMode(id)"
        :aria-pressed="(band?.mode ?? (work.mood?.rhythmSection ? 'rhythm' : 'off')) === id">{{ name }}</button>
    </div>
    <small v-if="!band && work.mood?.rhythmSection">沿用旧版律动，选择模式即可重新编排。</small>
    <template v-if="band && band.mode !== 'off'">
      <label class="density">密度 <input type="range" min="0" max="100" step="5" v-model.number="band.density" @change="emit('change')" />
        <output>{{ band.density }}%</output>
      </label>
      <div class="part" v-for="part in activeParts(band)" :key="part">
        <select v-if="part === 'chords'" aria-label="和弦乐器" v-model="harmonySound">
          <option value="piano">钢琴</option><option value="guitar">吉他</option>
          <option v-for="t in instruments" :key="t.id" :value="t.id">{{ t.name }}</option>
        </select>
        <select v-else-if="part === 'strings'" v-model="padSound" aria-label="铺底乐器">
          <option v-for="t in instruments" :key="t.id" :value="t.id">{{ t.name }}</option>
        </select>
        <span v-else>{{ partNames[part] }}</span>
        <div class="fader">
          <input v-model.number="band.mix[part].level" type="range" :aria-label="partNames[part] + '音量'" :title="band.mix[part].level+'%'" />
          <i :style="{width: (levels[part] ?? 0) + '%'}"></i>
        </div>
        <output>{{ band.mix[part].level }}</output>
        <button type="button" :aria-label="partNames[part] + '静音'" :aria-pressed="band.mix[part].mute"
          @click="band.mix[part].mute = !band.mix[part].mute">静</button>
        <button type="button" :aria-label="partNames[part] + '独听'" :aria-pressed="band.mix[part].solo"
          @click="band.mix[part].solo = !band.mix[part].solo">独</button>
      </div>
      <details>
        <summary>声像与和弦</summary>
        <label v-for="part in activeParts(band)" :key="part" class="density">{{ partNames[part] }}
          <input v-model.number="band.mix[part].pan" type="range" min="-100" max="100" :aria-label="partNames[part]+'声像'" />
          <output>{{ band.mix[part].pan }}</output>
        </label>
        <div class="lock" v-if="work.arrangement?.chords.length">
          <select v-model.number="bar" aria-label="选择小节">
            <option v-for="(name,i) in work.arrangement.chords" :key="i" :value="i">第 {{ i+1 }} 小节 · {{ name }}{{ band.locks[i] != null ? ' ✓' : '' }}</option>
          </select>
          <select :value="band.locks[chordBar] ?? ''" @change="lock" aria-label="锁定和弦">
            <option value="">自动</option>
            <option v-for="(chord,i) in palette" :key="i" :value="i">锁定 {{ chord.name }}</option>
          </select>
        </div>
      </details>
      <button v-if="work.notes.length" type="button" @click="band.seed++; emit('change')">换一版伴奏 · 保留词曲</button>
    </template>
  </section>
</template>
<style scoped>
.arranger { border-block: 1px solid var(--line); padding-block: 12px; display: grid; gap: 9px; min-width: 0; font-size: 12px; }
.title,.arranger .density { display:flex; align-items:center; justify-content:space-between; margin:0; gap:8px; }
.title strong { font-size:14px; }
.arranger button,.arranger select { padding: 5px 4px; font-size:12px; }
.arranger button[aria-pressed=true] { color:var(--mint); border-color:#538882; background:#20393e; }
.audition { color:var(--mint); border:none; background:transparent; }
.modes,.part,.lock { display:grid; grid-template-columns:repeat(3,1fr); gap:4px; align-items:center; }
.part { grid-template-columns: minmax(78px, 36%) minmax(36px,1fr) 26px 26px 26px; }
.part select { width:100%; min-width:0; text-overflow:ellipsis; }
.lock { grid-template-columns:1fr 1fr; margin-top:6px; }
.arranger input[type=range] { margin:0; padding:0; height:20px; width:100%; min-width:0; }
.arranger .density input { flex:1; }
output { font:12px Consolas, monospace; text-align:right; color:var(--mint); }
.fader { display:grid; border-bottom:2px solid #383f55; }
.fader i { height:2px; background:var(--mint); margin-bottom:-2px; }
summary { cursor:pointer; color:var(--muted); }
details[open] summary { margin-bottom:6px; }
</style>
