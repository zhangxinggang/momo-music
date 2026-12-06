<script setup lang="ts">
import AudioSeek from "./AudioSeek.vue";
import { computed, shallowRef, ref, onBeforeUnmount, watch } from "vue";
import { invoke, isTauri, Channel } from "@tauri-apps/api/core";
import { clockLabel } from "@momo/music-core/mood";
import { message } from "./model";
import { singerOptions, withRecommendedLevels } from "./singer-preferences";
import { chorusExcerpt } from "./chorus-excerpt";
import { seconds, type Work, type VocalTrack } from "@momo/music-core";
import type { SingerSettings, SingerVoice } from "./vocal-track";

import VoiceCreator from "./VoiceCreator.vue";
import demoPhrase from "./assets/voice-demo-score.json";

const props = defineProps<{ duration: number; work: Work }>();
const builtins: SingerVoice[] = [
  { id: "female", name: "清亮女声", kind: "female" },
  { id: "male", name: "沉静男声", kind: "male" },
  { id: "velvet", name: "暖绒 · 合成音色", kind: "synthetic" },
  { id: "glass", name: "透亮 · 合成音色", kind: "synthetic" },
  { id: "honey", name: "蜜糖女声", kind: "synthetic" },
  { id: "mist", name: "空灵女声", kind: "synthetic" },
  { id: "amber", name: "微醺女声", kind: "synthetic" },
  { id: "youth", name: "少年男声", kind: "synthetic" },
  { id: "husk", name: "烟嗓男声", kind: "synthetic" },
];
const popColors: Record<string, string> = { honey: "甜美轻快", mist: "柔和抒情", amber: "低回叙事", youth: "明亮清爽", husk: "低沉醇厚" };
const popTab = ref(false);
const demos = import.meta.glob("./assets/voice-demos/*.wav", {
  eager: true,
  query: "?url",
  import: "default",
}) as Record<string, string>;
const player = shallowRef<HTMLAudioElement>();
let objectUrl = "",
  revision = 0;
const activePreview = ref<{
  voiceId: string;
  mine: boolean;
  phase: "准备中" | "合成中" | "播放中";
}>();
const rendering = ref(false);
const creating = ref(false);
const removable = computed(() => voices.value.find(v =>
  v.id === settings.value.voice && v.kind === "custom" && v.id !== "default"));
function exitCreator() {
  creating.value = false;
  stopPreview();
  error.value = "";
}
function savedVoice(voice: SingerVoice) {
  voices.value.push(voice);
  settings.value.voice = voice.id;
  exitCreator();
}
async function deleteVoice() {
  const voice = removable.value;
  if (!voice || !confirm("删除本机音色「" + voice.name + "」？已合成的人声会保留，引用该音色的作品再次合成时需重新选择。")) return;
  stopPreview();
  loading.value = true;
  try {
    await invoke("delete_singing_voice", { id: voice.id });
    voices.value = voices.value.filter(v => v.id !== voice.id);
    settings.value.voice = voices.value[0].id;
  } catch (reason) {
    error.value = message(reason);
  } finally { loading.value = false; }
}
function stopPreview() {
  revision++;
  player.value?.pause();
  player.value = undefined;
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = "";
  activePreview.value = undefined;
  if (rendering.value) void invoke("cancel_singing").catch(() => {});
}
async function preview(voice: SingerVoice, mine: boolean, reference?: { wav: number[]; metadata: string }) {
  stopPreview();
  const rev = revision;
  let requestedRender = false;
  activePreview.value = { voiceId: voice.id, mine, phase: "准备中" };
  error.value = "";
  try {
    let src = demos["./assets/voice-demos/" + voice.id + ".wav"];
    if (mine || !src || settings.value.cantonese) {
      if (!isTauri()) throw Error("试唱作品请使用桌面版。");
      const { singingForVoice, cantonesePhones } = await import("@momo/music-core/singing");
      if (rev !== revision) return;
      const work = mine ? chorusExcerpt(props.work) : props.work;
      const options = { ...settings.value, voice: voice.id, randomSeed: false };
      const segments = mine ? singingForVoice(work, options, props.work) : !options.cantonese ? demoPhrase :
        demoPhrase.map(segment=>({...segment, language:"Cantonese", phoneme:segment.text.split(" ")
          .map(word=>word.startsWith("<") ? word : cantonesePhones(word)[0]).join(" ")}));
      activePreview.value.phase = "合成中";
      requestedRender = true;
      rendering.value = true;
      const track = await invoke<VocalTrack & { previewAudio?: number[] }>("render_singing", {
        workId: work.id,
        durationMs: mine
          ? Math.max(1000, Math.round(seconds(work) * 1000))
          : 8000,
        options: { ...singerOptions(options), preview: reference },
        segments,
        progress: new Channel(),
      });
      if (rev !== revision) return;
      const audio = track.previewAudio ? new Uint8Array(track.previewAudio).buffer : await invoke<ArrayBuffer>("load_singing", {
        workId: work.id,
        takeId: track.id,
      });
      if (rev !== revision) return;
      objectUrl = URL.createObjectURL(new Blob([audio], { type: "audio/wav" }));
      src = objectUrl;
    }
    if (rev !== revision) return;
    player.value = new Audio(src);
    player.value.onended = () => {
      if (rev === revision) stopPreview();
    };
    await player.value.play();
    if (rev === revision) activePreview.value.phase = "播放中";
  } catch (e) {
    if (rev === revision) {
      stopPreview();
      error.value = message(e);
    }
  } finally {
    if (requestedRender) rendering.value = false;
  }
}
onBeforeUnmount(stopPreview);
watch(() => props.work.id, exitCreator);
const settings = defineModel<SingerSettings>({ required: true });
const dialog = ref<HTMLDialogElement>();
const voices = ref<SingerVoice[]>(builtins);
const hasPop = computed(() => voices.value.some(v => popColors[v.id]));
const visibleVoices = computed(() => voices.value.filter(v => !!popColors[v.id] === popTab.value && (!settings.value.cantonese || v.id !== "qixuan")));
watch(() => settings.value.voice, id => { popTab.value = !!popColors[id]; });
watch(() => settings.value.cantonese, enabled => {
  stopPreview();
  if (enabled && settings.value.voice === "qixuan") settings.value.voice="female";
});
function showTab(pop: boolean) {
  stopPreview();
  popTab.value = pop;
}
const loading = ref(false);
const error = ref("");
const importInput = ref<HTMLInputElement>();
const presets = [
  { name: "快速", steps: 4, guidance: 0 },
  { name: "均衡", steps: 8, guidance: 1.5 },
  { name: "细致", steps: 16, guidance: 3 },
];
const preset = computed(() =>
  presets.find(
    (item) =>
      item.steps === settings.value.steps &&
      item.guidance === settings.value.guidance,
  ),
);

async function open() {
  error.value = "";
  popTab.value = !!popColors[settings.value.voice];
  dialog.value?.showModal();
  if (!isTauri()) {
    voices.value = builtins;
    return;
  }
  loading.value = true;
  try {
    voices.value = await invoke<SingerVoice[]>("list_singing_voices");
    if (
      voices.value.length &&
      !voices.value.some((voice) => voice.id === settings.value.voice)
    )
      settings.value.voice = voices.value[0].id;
  } catch (reason) {
    error.value = message(reason);
  } finally {
    loading.value = false;
  }
}

async function importVoice(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  if (!files.length) return;
  const wav = files.find((file) => /\.wav$/iu.test(file.name));
  const metadata = files.find((file) => /\.json$/iu.test(file.name));
  if (
    files.length !== 2 ||
    !wav ||
    !metadata ||
    wav.size > 10_000_000 ||
    metadata.size > 1_000_000
  ) {
    error.value = "请选择一份清唱 WAV 和对应的标注 JSON。";
    return;
  }
  loading.value = true;
  error.value = "";
  try {
    const voice = await invoke<SingerVoice>("import_singing_voice", {
      name: wav.name.slice(0, -4).slice(0, 80),
      wav: Array.from(new Uint8Array(await wav.arrayBuffer())),
      metadata: await metadata.text(),
    });
    voices.value.push(voice);
    settings.value.voice = voice.id;
  } catch (reason) {
    error.value = message(reason);
  } finally {
    loading.value = false;
  }
}

function usePreset(value: (typeof presets)[number]) {
  settings.value.steps = value.steps;
  settings.value.guidance = value.guidance;
}
defineExpose({ open });
</script>

<template>
  <dialog
    ref="dialog"
    class="dialog singing-dialog"
    @close="exitCreator"
    aria-labelledby="singing-dialog-title"
  >
    <header class="singing-heading">
      <div>
        <h2 id="singing-dialog-title">演唱设置</h2>
        <p>
          SoulX‑Singer <span aria-hidden="true">/</span> 整曲 ·
          <time>{{ clockLabel(duration) }}</time>
        </p>
      </div>
      <div class="settings-actions">
        <button v-if="!creating" type="button" :disabled="rendering"
          title="恢复细致合成、人声 85% 和伴奏 56%，保留当前音色、语言和音区"
          @click="settings = withRecommendedLevels(settings)">恢复推荐参数</button>
        <button type="button" class="cta" @click="dialog?.close()">完成</button>
      </div>
    </header>
    <div class="singing-controls">
      <AudioSeek v-if="player" :audio="player" />
      <VoiceCreator v-if="creating" :key="work.id" :can-sing="!!work.words.length"
        :phase="activePreview?.phase" :rendering="rendering" :demo="demos['./assets/voice-demos/female.wav']"
        @stop="stopPreview" @close="exitCreator" @saved="savedVoice"
        @preview="(mine, reference) => preview({ id: 'preview', name: '音色预览', kind: 'custom' }, mine, reference)" />
      <template v-else>
      <fieldset class="voice-section" :disabled="loading">
        <legend>人声音色</legend>
        <label class="language-choice"><input type="checkbox" v-model="settings.cantonese" :disabled="rendering" /> 粤语演唱
          <small>{{settings.cantonese ? "粤拼逐字对齐 · 仅 SoulX 音色" : "默认普通话"}} · 已有录音需重新合成</small>
        </label>
        <div v-if="hasPop" class="voice-tabs">
          <button type="button" :disabled="rendering" :aria-pressed="!popTab" @click="showTab(false)">常用与自建</button>
          <button type="button" :disabled="rendering" :aria-pressed="popTab" @click="showTab(true)">流行音色 · 5</button>
          <small>已选 {{ voices.find(v => v.id === settings.voice)?.name }}</small>
        </div>
        <div class="voice-list">
          <div
            v-for="voice in visibleVoices"
            :key="voice.id"
            class="voice-row"
            :class="[voice.kind, { selected: voice.id === settings.voice }]"
          >
            <label class="voice-option">
              <input
                v-model="settings.voice"
                type="radio"
                name="singer-voice"
                :value="voice.id"
              />
              <strong :title="voice.name">{{ voice.name }}</strong>
              <small>{{ voice.kind === "custom" ? "本机音色" : popColors[voice.id] || (settings.cantonese ? "粤语" : "普通话") }}</small>
            </label>
            <div v-if="activePreview?.voiceId === voice.id" class="preview-actions active">
              <span role="status">
                <i class="meter" aria-hidden="true"><i></i><i></i><i></i><i></i></i>
                {{ activePreview.mine ? "副歌" : "示例" }}{{ activePreview.phase }}
              </span>
              <button type="button" @click="stopPreview">停止</button>
            </div>
            <div v-else class="preview-actions">
              <button type="button" :disabled="rendering" @click="preview(voice, false)">
                听示例
              </button>
              <button
                type="button"
                :disabled="rendering || !work.words.length || !isTauri()"
                :title="!isTauri() ? '试唱作品请使用桌面版' : !work.words.length ? '请先为曲谱配词' : '用我的副歌试唱'"
                @click="preview(voice, true)"
              >
                试唱副歌
              </button>
            </div>
          </div>
        </div>
        <p v-if="loading" class="render-note" role="status">
          正在读取本机音色…
        </p>
        <div class="voice-import" v-if="isTauri()">
          <button type="button" class="cta" :disabled="rendering" @click="exitCreator(); creating = true">创建音色</button>
          <small>只需一段录音，自动生成 JSON</small>
          <button type="button" v-if="removable" :disabled="rendering" @click="deleteVoice">删除所选音色</button>
          <details class="advanced-voice">
            <summary>已有标注</summary>
            <button type="button" :disabled="rendering" @click="importInput?.click()">导入 WAV 和 JSON</button>
          </details>
          <input
            ref="importInput"
            type="file"
            accept=".wav,.json"
            multiple
            hidden
            @change="importVoice"
          />
        </div>
      </fieldset>

      <div class="studio-console">
        <fieldset class="render-panel">
          <legend>合成品质</legend>
          <div class="quality-options" role="group" aria-label="合成品质">
            <button
              v-for="item in presets"
              :key="item.name"
              type="button"
              :aria-pressed="preset === item"
              @click="usePreset(item)"
            >
              {{ item.name }} <small>{{ item.steps }} 步</small>
            </button>
          </div>
          <p class="render-note" v-if="work.vocal">当前录音为{{ work.vocal.voiceName }}。{{ work.vocal.masterId ? "混音设置仅用于实时合奏。重新合成会移除此作品的母带关联。" : "混音在下次播放时生效，音色、语言和品质需重新合成。" }}</p>
          <p class="render-note" v-else>整曲在本机合成，人声轨随曲谱保存。</p>
        </fieldset>

        <fieldset class="mix-panel">
          <legend>播放混音</legend>
          <label class="language-choice">
            <input type="checkbox" v-model="settings.autoMix" /> 自动平衡
            <small v-if="work.vocal?.bandTrimDb != null">当前人声已校准，保留原混音</small>
            <small v-else>全乐队合奏时平衡人声与乐器，下次播放生效</small>
          </label>
          <label class="level">
            <span
              >人声 <output>{{ settings.vocalLevel }}%</output></span
            >
            <input
              v-model.number="settings.vocalLevel"
              type="range"
              min="0"
              max="100"
              aria-label="人声音量"
            />
          </label>
          <label class="level">
            <span
              >伴奏 <output>{{ settings.accompanimentLevel }}%</output></span
            >
            <input
              v-model.number="settings.accompanimentLevel"
              type="range"
              min="0"
              max="100"
              aria-label="伴奏音量"
            />
          </label>
        </fieldset>
      </div>

      <details class="technical">
        <summary>精细参数</summary>
        <div class="technical-fields">
          <label
            >采样步数<input
              v-model.number="settings.steps"
              type="number"
              min="1"
              max="32"
              step="1"
          /></label>
          <label v-if="settings.voice !== 'qixuan'"
            >引导强度<input
              v-model.number="settings.guidance"
              type="number"
              min="0"
              max="6"
              step="0.1"
          /></label>
          <label
            >演唱音域<select v-model="settings.register">
              <option value="auto">自动匹配音色</option>
              <option value="original">按原谱</option>
              <option value="lower">低八度</option>
              <option value="higher">高八度</option>
              <option value="custom">自定移调</option>
            </select></label
          >
          <label v-if="settings.voice !== 'qixuan'"
            >模型精度<select v-model="settings.precision">
              <option value="auto">自动 · 优先 F16</option>
              <option value="q8">Q8</option>
              <option value="f16">F16</option>
            </select></label
          >
          <label
            >CPU 线程<select v-model.number="settings.threads">
              <option :value="0">自动</option>
              <option
                v-for="threads in [2, 4, 6, 8, 12, 16, 24, 32]"
                :key="threads"
                :value="threads"
              >
                {{ threads }} 线程
              </option>
            </select></label
          >
          <label
            >种子<input
              v-model.number="settings.seed"
              type="number"
              min="0"
              max="2147483647"
              step="1"
              :disabled="settings.randomSeed"
          /></label>
          <label class="seed-toggle"
            ><input v-model="settings.randomSeed" type="checkbox" />
            每次重新随机取种子</label
          >
          <label v-if="settings.register === 'custom'"
            >人声移调（半音）<input
              v-model.number="settings.pitchShift"
              type="number"
              min="-24"
              max="24"
              step="1"
          /></label>
        </div>
      </details>
      </template>
      <p v-if="error" class="settings-error" role="alert">{{ error }}</p>
    </div>
  </dialog>
</template>

<style scoped>
.singing-dialog {
  --console: #101724;
  --surface: #1c293b;
  --edge: #304156;
  --paper: #f3ebda;
  --mint: #7ce7d8;
  --amber: #e7b986;
  width: min(680px, calc(100% - 28px));
  max-height: calc(100dvh - 28px);
  padding: 0;
  overflow: auto;
  color: #e9eef5;
  border: 1px solid #42526a;
  background: var(--console);
  border-radius: 14px;
}
.singing-dialog::backdrop {
  background: #090e19ca;
}
.singing-heading {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding: 12px 22px;
  border-bottom: 1px solid var(--edge);
  background: var(--console);
}
.singing-heading h2 {
  margin: 0;
  color: var(--paper);
  font-size: 21px;
  letter-spacing: 0.065em;
}
.settings-actions { display: flex; gap: 8px; align-items: center; flex-shrink: 0; }
.settings-actions button { white-space: nowrap; }
@media (max-width: 470px) {
  .singing-heading { padding-inline: 12px; gap: 8px; }
  .settings-actions button { padding-inline: 7px; font-size: 12px; }
}
.singing-heading p {
  margin: 5px 0 0;
  color: var(--muted);
  font-size: 12px;
}
.singing-heading p span {
  margin-inline: 4px;
  color: var(--mint);
}
time,
.level output {
  font-family: Consolas, monospace;
  color: var(--mint);
}
.singing-controls {
  display: grid;
  gap: 18px;
  padding: 15px 22px 20px;
}
.singing-controls fieldset {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
.singing-controls legend,
.technical summary {
  margin-bottom: 9px;
  padding: 0;
  color: var(--paper);
  font-weight: 650;
}
.studio-console {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.voice-tabs { display:flex; align-items:center; gap:6px; margin-bottom:10px; flex-wrap:wrap; }
.voice-tabs button { padding:5px 10px; font-size:12px; }
.voice-tabs [aria-pressed=true] { color:var(--mint); border-color:var(--mint); background:#76e7dd12; }
.voice-tabs small { margin-left:auto; color:var(--muted); font-size:11px; }
.advanced-voice { margin-left:auto; font-size:12px; color:var(--muted); }
.advanced-voice summary { cursor:pointer; }
.advanced-voice button { margin-top:6px; font-size:12px; }
.voice-list {
  display: grid;
  gap: 5px;
}
.voice-row {
  --voice-accent: var(--mint);
  display: grid;
  grid-template-columns: minmax(0, 1fr) 176px;
  align-items: center;
  gap: 10px;
  padding: 6px 10px 6px 12px;
  background: #182435;
  border: 1px solid var(--edge);
  border-radius: 7px;
}
.voice-row.male { --voice-accent: var(--amber); }
.voice-row.selected {
  border-color: #4c626f;
  box-shadow: inset 3px 0 var(--voice-accent);
  background: var(--surface);
}
.voice-option {
  display: flex;
  gap: 10px;
  margin: 0;
  font-size: 14px;
  color: var(--ink);
  min-width: 0;
  align-items: center;
  min-height: 32px;
  cursor: pointer;
}
.voice-option input {
  margin: 0;
  flex: none;
  accent-color: var(--voice-accent);
}
.voice-option strong {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.voice-option small {
  flex: none;
  font-size: 11px;
}
.preview-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  white-space: nowrap;
}
.preview-actions button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 0 10px;
  height: 30px;
  font-size: 12px;
}
.preview-actions button:first-child::before {
  content: "";
  border: 4px solid transparent;
  border-left: 6px solid var(--mint);
  border-right: 0;
}
.preview-actions.active {
  color: var(--mint);
  font-size: 12px;
  gap: 12px;
}
.preview-actions.active button {
  color: var(--mint);
  background: #20393e;
  border-color: #57968f;
}
.preview-actions.active button:hover { background: #295158; }
.preview-actions.active button::before {
  content: "";
  width: 8px;
  height: 8px;
  background: currentColor;
  border-radius: 1px;
}
.preview-actions span, .meter {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.meter { gap: 2px; }
.meter i {
  width: 2px;
  height: 13px;
  background: currentColor;
  border-radius: 1px;
  animation: voice-pulse .55s ease-in-out infinite alternate;
}
.meter i:nth-child(odd) { height: 8px; animation-delay: -.3s; }
.meter i:last-child { animation-delay: -.15s; }
@keyframes voice-pulse {
  to { transform: scaleY(.35); }
}
@media (prefers-reduced-motion: reduce) {
  .meter i { animation: none; }
}
@media (max-width: 540px) {
  .voice-option small { display: none; }
}
@media (max-width: 450px) {
  .voice-row { grid-template-columns: minmax(0, 1fr) 136px; gap: 4px; padding-inline: 7px; }
  .voice-option { gap: 6px; font-size: 13px; }
  .preview-actions button { padding-inline: 6px; }
  .preview-actions.active { gap: 6px; }
  .meter { display: none; }
}
.voice-import {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-top: 8px;
}
.voice-import small,
.render-note,
.quality-options small {
  color: var(--muted);
  font-size: 11px;
}
.studio-console {
  gap: 18px;
  border-top: 1px solid var(--edge);
  padding-top: 14px;
}
.language-choice { display:flex; align-items:center; gap:8px; margin:6px 0 12px; }
.language-choice small { color:var(--muted); }
.quality-options {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}
.quality-options button {
  display: grid;
  justify-items: center;
  padding-inline: 5px;
  gap: 3px;
}
.quality-options button[aria-pressed="true"] {
  color: var(--mint);
  border-color: #57968f;
  background: #20393e;
}
.render-note {
  margin: 8px 0 0;
  line-height: 1.45;
}
.mix-panel {
  display: grid;
  gap: 5px;
}
.level {
  display: grid;
  gap: 4px;
  font-size: 12px;
}
.level span {
  display: flex;
  justify-content: space-between;
  gap: 6px;
}
.level input {
  width: 100%;
  height: 24px;
  min-height: 0;
  padding: 0;
  margin: 0;
  accent-color: var(--mint);
}
.technical {
  border-top: 1px solid var(--edge);
  padding-top: 12px;
}
.technical summary {
  cursor: pointer;
  margin-bottom: 0;
}
.technical-fields {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: end;
  gap: 9px 10px;
  padding-top: 10px;
}
.technical-fields label {
  display: grid;
  gap: 5px;
  min-width: 0;
  font-size: 12px;
}
.technical-fields input[type="number"],
.technical-fields select {
  width: 100%;
  min-width: 0;
}
.technical-fields .seed-toggle {
  display: flex;
  align-items: center;
  padding-bottom: 6px;
}
.seed-toggle input {
  accent-color: var(--mint);
}
.settings-error {
  margin: 0;
  color: #f7b2a6;
  font-size: 12px;
}
.singing-dialog :focus-visible {
  outline: 2px solid var(--mint);
  outline-offset: 2px;
}
@media (max-width: 480px) {
  .studio-console {
    grid-template-columns: 1fr;
  }
  .technical-fields {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .singing-heading,
  .singing-controls {
    padding-inline: 14px;
  }
}
</style>
