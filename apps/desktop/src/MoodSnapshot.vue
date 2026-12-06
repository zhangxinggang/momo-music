<script setup lang="ts">
import { computed, ref } from "vue";
import { seconds, totalBeats, type MoodPoint, type Work } from "@momo/music-core";
import { clockLabel } from "@momo/music-core/mood";
import { moodCubics } from "@momo/music-core/mood-curve";
import { instruments, resolveInstrument } from "@momo/audio-engine";
import { readWorkLyrics, readWorkLyricLines, readWorkScore } from "./manual-notation";
import PlaybackSeek from "./PlaybackSeek.vue";
import ManualScore from "./ManualScore.vue";

const props = defineProps<{
  work: Work; time: number | null; disabled: boolean; singing: boolean; singingError: string;
  singingStatus: string; finished: boolean; stale: boolean; renderProgress: { completed: number; total: number };
}>();
const withVocal = defineModel<boolean>("withVocal", { required: true });
const emit = defineEmits<{
  play: [from: number, master?: boolean]; render: []; cancelSinging: []; singingSettings: []; stop: []; audition: [pitch: number]; practice: [];
}>();
const reader = ref<InstanceType<typeof ManualScore>>();
const useMaster = ref(!!props.work.vocal?.masterId);
const mode = computed({
  get: () => props.work.vocal?.masterId && useMaster.value ? "master" : withVocal.value ? "voice" : "band",
  set: (value:string) => {
    useMaster.value = value === "master";
    withVocal.value = value !== "band";
  },
});
const entries = computed(() => readWorkScore(props.work));
const units=computed(()=>props.work.words.length ? readWorkLyrics(props.work) : []);
const lyrics = computed(() => readWorkLyricLines(props.work));
const snapshot = computed(() => props.work.mood?.snapshot);
const overview = computed(() => {
  const wave = snapshot.value?.waveform;
  if (!wave?.length) return;
  const point = ({ x, y }: MoodPoint) => `${x * 1000},${44 - y * 42}`;
  const outline = moodCubics(wave).map(s => `C${point(s.first)} ${point(s.second)} ${point(s.end)}`).join("");
  const beats = totalBeats(props.work);
  const velocities = props.work.notes.map(n => `M${point({ x: n.beat / beats, y: n.velocity })}V44`).join("");
  return { outline: "M" + point(wave[0]) + outline, velocities };
});
const instrument = computed(() => instruments.find(item => item.id === resolveInstrument(props.work.mood?.instrument))!.name);
const duration = computed(() => seconds(props.work));
const position = computed(() => props.finished ? duration.value
  : Math.min(duration.value, Math.max(0, props.time ?? reader.value?.playbackStart() ?? 0)));
const choruses = computed(() => props.work.sections?.filter(section => section.role === "chorus").length ?? 0);
const vocalPercent = computed(() => props.renderProgress.total
  ? Math.min(100, Math.floor(props.renderProgress.completed * 100 / props.renderProgress.total)) : undefined);
const playbackStart = () => props.finished ? 0 : reader.value?.playbackStart() ?? 0;
</script>

<template>
  <div class="mood-snapshot">
    <template v-if="entries.length">
      <div class="snapshot-head">
        <p class="snapshot-details">{{ instrument }} <span>{{ +work.bpm.toFixed(1) }} BPM</span> <span>{{ work.key }}</span>
          <span v-if="snapshot?.waveform">音乐波形</span>
          <span v-if="choruses">副歌 {{ choruses }} 次</span>
          <span v-if="work.arrangement">{{work.mood?.band?.mode === 'rhythm' ? '鼓与贝斯' : '流行乐队'}} · {{work.arrangement.chords[Math.floor(position * work.bpm / 240)] ?? work.arrangement.chords.at(-1)}}</span>
        </p>
        <p v-if="snapshot" class="interpretation">{{ snapshot.interpretation }}</p>
        <p v-if="stale" class="snapshot-stale">创作内容已修改，可重新生成。</p>
      </div>
      <div class="snapshot-score" :class="{ 'has-lyrics': lyrics.length }" :inert="disabled">
        <ManualScore ref="reader" :entries="entries" :time="time" :title="work.title"
          :show-keys="false" :lyrics="lyrics" :units="units" :show-lyrics="!!lyrics.length"
          @stop="time !== null && emit('stop')" @audition="emit('audition', $event)" />
      </div>
      <div class="snapshot-transport">
        <div class="snapshot-controls">
          <button class="cta" type="button" :disabled="disabled || singing"
            @click="time === null ? emit('play', playbackStart(), mode==='master') : emit('stop')">
            {{ time === null ? "▶ 播放" : "■ 停止" }}
          </button>
          <button type="button" :disabled="disabled || singing" @click="emit('practice')">手弹此曲</button>
          <select v-if="work.vocal?.masterId" v-model="mode" aria-label="播放版本" :disabled="time !== null || singing">
            <option value="master">成品母带</option>
            <option value="voice">实时合奏</option>
            <option value="band">仅伴奏</option>
          </select>
          <label v-else-if="work.vocal" class="snapshot-vocal">
            <input v-model="withVocal" type="checkbox" :disabled="time !== null || singing" /> 同播人声
          </label>
          <div v-if="overview" class="wave-key">
            <span>手绘强度</span><span>音符力度</span>
          </div>
        </div>
        <PlaybackSeek :duration="duration" :position="position" :disabled="disabled || singing" @seek="emit('play',$event,mode==='master')">
          <template v-if="overview" #overview="{ fraction }">
            <svg viewBox="0 0 1000 44" preserveAspectRatio="none" class="wave-overview" role="img" aria-label="手绘强度曲线与曲谱音符力度对照">
              <path :d="overview.velocities" stroke="#99b9ff" opacity=".68" />
              <path :d="overview.outline" stroke="var(--mint)" stroke-width="2" />
              <path :d="`M${fraction * 1000} 0V44`" stroke="white" />
            </svg>
          </template>
        </PlaybackSeek>
      </div>
      <div v-if="work.words.length" class="vocal-lane">
        <span class="vocal-meter" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
        <div class="vocal-label">
          <strong>整曲人声</strong>
          <span role="status">{{ singing ? singingStatus : work.vocal ? work.vocal.voiceName + ' · ' + clockLabel(duration) : '尚未合成' }}</span>
        </div>
        <div class="vocal-actions">
          <button type="button" :disabled="singing || disabled || time !== null" @click="emit('singingSettings')">演唱设置</button>
          <button type="button" class="render-vocal" :disabled="!singing && (disabled || time !== null)"
            @click="singing ? emit('cancelSinging') : emit('render')">{{ singing ? '取消合成' : work.vocal ? '重新合成' : '合成整曲' }}</button>
        </div>
        <div v-if="singing" class="render-progress">
          <div class="render-track" role="progressbar" aria-label="人声合成进度"
            :aria-valuenow="vocalPercent" :class="{ 'is-preparing': vocalPercent === undefined }">
            <div class="render-fill" :style="{ width: vocalPercent === undefined ? '30%' : vocalPercent + '%' }"></div>
          </div>
          <span>{{ vocalPercent === undefined ? "准备中" : vocalPercent + "%" }}</span>
        </div>
        <p v-if="singingError" role="alert" class="singing-status">{{ singingError }}</p>
      </div>
    </template>
    <div v-else class="snapshot-empty">
      <svg viewBox="0 0 210 64" fill="none" aria-hidden="true">
        <path d="M2 12h206M2 22h206M2 32h206M2 42h206M2 52h206" stroke="#8496cf" opacity=".24" />
        <g stroke-width="2.5" stroke-linecap="round">
          <path d="M52 42V15" stroke="#57f1dc" /><path d="M108 32V5" stroke="#9a86ff" />
          <path d="M164 22V49" stroke="#fc79be" />
        </g>
        <ellipse cx="46" cy="42" rx="7" ry="5" fill="#57f1dc" />
        <ellipse cx="102" cy="32" rx="7" ry="5" fill="#9a86ff" />
        <ellipse cx="170" cy="22" rx="7" ry="5" fill="#fc79be" />
      </svg>
      <strong>生成曲谱后，在这里试听</strong>
      <p>{{ work.mood?.drawMode === 'waveform'
        ? '画出音乐波形，再选择「生成曲谱并配词」。'
        : '画一条状态曲线，或填写场景、创作描述后生成曲谱。' }}</p>
      <slot name="empty-action" />
    </div>
  </div>
</template>

<style scoped>
.mood-snapshot { display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; background: #0c1121; }
.snapshot-head { padding: 16px clamp(12px, 3vw, 24px) 12px; }
.snapshot-head p { margin: 0; overflow-wrap: anywhere; }
.snapshot-head .interpretation { margin-top: 6px; color: var(--ink); line-height: 1.5; }
.snapshot-head .snapshot-stale { margin-top: 6px; color: var(--muted); font-size: 12px; }
.snapshot-details { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 16px; color: var(--muted); font-size: 12px; }
.snapshot-details span:first-child { color:#57f1dc; font-family:"Cascadia Mono",Consolas,monospace; }
.snapshot-details span:nth-child(2) { color:#c4b8ff; }
.snapshot-score { display: flex; flex: 1; flex-direction: column; min-height: 0; padding: 0 clamp(12px, 3vw, 24px); overflow-y: auto; }
.snapshot-score :deep(.score-paper) { flex: 0 0 auto; }
.snapshot-score.has-lyrics :deep(.score-lyrics) { min-height: 7.5rem; }
.snapshot-transport {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: clamp(8px, 2vw, 16px);
  border-top: 1px solid var(--line);
  padding: 12px clamp(12px, 3vw, 24px);
  background: var(--panel);
}
.snapshot-transport button { white-space: nowrap; min-width: 82px; }
.snapshot-controls { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 6px; }
.wave-key { display: flex; align-items: center; gap: 14px; margin-left: auto; color: var(--muted); font-size: 12px; }
.wave-key span::before { content: ""; display: inline-block; width: 15px; height: 2px; margin-right: 6px; vertical-align: middle; background: var(--mint); }
.wave-key span + span::before { height: 10px; background: repeating-linear-gradient(90deg, #99b9ff 0 2px, transparent 2px 4px); }
.wave-overview { width: 100%; height: 100%; fill: none; }
.wave-overview path { vector-effect: non-scaling-stroke; }
.snapshot-transport .playback-seek { flex:1; grid-column:1/-1; }
.snapshot-position { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.snapshot-position span { display: inline-block; margin-inline-start: 7px; min-width: 4ch; text-align: right; }
.snapshot-vocal { display: inline-flex; gap: 5px; align-items: center; margin-inline-start: 4px; color: var(--muted); }
.snapshot-vocal input { accent-color: var(--mint); }
.vocal-lane { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 8px 14px; align-items: center;
  padding: 10px clamp(12px, 3vw, 24px); border-top: 1px solid var(--line); background: #101629; }
.vocal-meter { display: flex; align-items: center; gap: 2px; padding: 0 5px; }
.vocal-meter i { width: 2px; height: 10px; border-radius: 4px; background: var(--mint); }
.vocal-meter i:nth-child(2), .vocal-meter i:nth-child(4) { height: 16px; background:#8ab5ff; }
.vocal-meter i:nth-child(3) { height: 23px; background:#9a86ff; }
.vocal-meter i:nth-child(4), .vocal-meter i:nth-child(5) { background:#fc79be; }
.vocal-label { display: grid; gap: 2px; min-width: 0; }
.vocal-label span { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.vocal-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.vocal-actions button { white-space: nowrap; }
button.render-vocal { color: var(--mint); border-color: #29575e; background: #15313a; }
.render-progress { grid-column: 1 / -1; display: flex; align-items: center; gap: 9px; color: var(--mint); font-size: 12px; }
.render-progress span { min-width: 3.5ch; text-align: right; font-variant-numeric: tabular-nums; }
.render-track { flex: 1; min-width: 0; height: 7px; overflow: hidden; border-radius: 4px; background: #333e52; }
.render-fill { height: 100%; border-radius: inherit; background: var(--mint); }
.is-preparing .render-fill { animation: vocal-preparing 1.5s ease-in-out infinite alternate; }
@keyframes vocal-preparing { from { transform: translateX(-60%); } to { transform: translateX(280%); } }
@media (prefers-reduced-motion: reduce) { .is-preparing .render-fill { animation: none; } }
.singing-status { grid-column: 1 / -1; margin: 0; color: #ffb7a5; font-size: 12px; }
@media (max-width: 620px) { .vocal-actions { grid-column: 2 / -1; } }
.snapshot-empty {
  display: grid; flex: 1; min-height: 230px; justify-items:center; align-content:center; padding:20px;
  background:radial-gradient(ellipse 62% 55% at center,#30245644,transparent);
  color:var(--muted); text-align:center;
}
.snapshot-empty svg { width:min(210px,88%); margin-bottom:12px; filter:drop-shadow(0 0 5px #9a86ff42); }
.snapshot-empty strong { color:var(--ink); font-size:16px; }
.snapshot-empty p { margin:7px 0 18px; font-size:13px; line-height:1.7; }
</style>
