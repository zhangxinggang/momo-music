<script setup lang="ts">
import { computed, ref } from "vue";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { clockLabel } from "@momo/music-core/mood";
import { message } from "./model";
import type { SingerSettings, SingerVoice } from "./vocal-track";

defineProps<{ duration: number }>();
const settings = defineModel<SingerSettings>({ required: true });
const dialog = ref<HTMLDialogElement>();
const voices = ref<SingerVoice[]>([]);
const loading = ref(false);
const error = ref("");
const importInput = ref<HTMLInputElement>();
const presets = [
  { name: "快速", steps: 4, guidance: 0 },
  { name: "均衡", steps: 8, guidance: 1.5 },
  { name: "细致", steps: 16, guidance: 3 },
];
const preset = computed(() => presets.find(item => item.steps === settings.value.steps && item.guidance === settings.value.guidance));

async function open() {
  error.value = "";
  dialog.value?.showModal();
  if (!isTauri()) {
    error.value = "请在桌面端使用本地音色。";
    return;
  }
  loading.value = true;
  try {
    voices.value = await invoke<SingerVoice[]>("list_singing_voices");
    if (voices.value.length && !voices.value.some(voice => voice.id === settings.value.voice))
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
  const wav = files.find(file => /\.wav$/iu.test(file.name));
  const metadata = files.find(file => /\.json$/iu.test(file.name));
  if (files.length !== 2 || !wav || !metadata || wav.size > 10_000_000 || metadata.size > 1_000_000) {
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

function usePreset(value: typeof presets[number]) {
  settings.value.steps = value.steps;
  settings.value.guidance = value.guidance;
}
defineExpose({ open });
</script>

<template>
  <dialog ref="dialog" class="dialog singing-dialog" aria-labelledby="singing-dialog-title">
    <header class="singing-heading">
      <div>
        <h2 id="singing-dialog-title">演唱设置</h2>
        <p>SoulX‑Singer <span aria-hidden="true">/</span> 整曲 · <time>{{ clockLabel(duration) }}</time></p>
      </div>
      <button type="button" class="cta" @click="dialog?.close()">完成</button>
    </header>
    <div class="singing-controls">
      <fieldset class="voice-section" :disabled="loading">
        <legend>人声音色</legend>
        <div class="voice-grid" role="radiogroup" aria-label="人声音色">
          <label v-for="voice in voices" :key="voice.id" class="voice-option" :class="[voice.kind, { selected: voice.id === settings.voice }]">
            <input v-model="settings.voice" type="radio" name="singer-voice" :value="voice.id" />
            <span><small>{{ voice.kind === 'custom' ? '本机音色' : '普通话' }}</small><strong>{{ voice.name }}</strong></span>
          </label>
        </div>
        <p v-if="loading" class="render-note" role="status">正在读取本机音色…</p>
        <div class="voice-import" v-if="isTauri()">
          <button type="button" @click="importInput?.click()">导入音色</button>
          <small>清唱 WAV + SoulX‑Singer JSON</small>
          <input ref="importInput" type="file" accept=".wav,.json" multiple hidden @change="importVoice" />
        </div>
      </fieldset>

      <div class="studio-console">
        <fieldset class="render-panel">
          <legend>合成品质</legend>
          <div class="quality-options" role="group" aria-label="合成品质">
            <button v-for="item in presets" :key="item.name" type="button" :aria-pressed="preset === item" @click="usePreset(item)">
              {{ item.name }} <small>{{ item.steps }} 步</small>
            </button>
          </div>
          <p class="render-note">整曲在本机合成，人声轨随曲谱保存。</p>
        </fieldset>

        <fieldset class="mix-panel">
          <legend>播放混音</legend>
          <label class="level">
            <span>人声 <output>{{ settings.vocalLevel }}%</output></span>
            <input v-model.number="settings.vocalLevel" type="range" min="0" max="100" aria-label="人声音量" />
          </label>
          <label class="level">
            <span>伴奏 <output>{{ settings.accompanimentLevel }}%</output></span>
            <input v-model.number="settings.accompanimentLevel" type="range" min="0" max="100" aria-label="伴奏音量" />
          </label>
        </fieldset>
      </div>

      <details class="technical">
        <summary>精细参数</summary>
        <div class="technical-fields">
          <label>采样步数<input v-model.number="settings.steps" type="number" min="1" max="32" step="1" /></label>
          <label>引导强度<input v-model.number="settings.guidance" type="number" min="0" max="6" step="0.1" /></label>
          <label>演唱音域<select v-model="settings.register">
            <option value="original">按原谱</option>
            <option value="lower">低八度</option>
            <option value="higher">高八度</option>
            <option value="custom">自定移调</option>
          </select></label>
          <label>模型精度<select v-model="settings.precision">
            <option value="auto">自动 · 优先 F16</option>
            <option value="q8">Q8</option>
            <option value="f16">F16</option>
          </select></label>
          <label>CPU 线程<select v-model.number="settings.threads">
            <option :value="0">自动</option>
            <option v-for="threads in [2, 4, 6, 8, 12, 16, 24, 32]" :key="threads" :value="threads">{{ threads }} 线程</option>
          </select></label>
          <label>种子<input v-model.number="settings.seed" type="number" min="0" max="2147483647" step="1" :disabled="settings.randomSeed" /></label>
          <label class="seed-toggle"><input v-model="settings.randomSeed" type="checkbox" /> 每次重新随机取种子</label>
          <label v-if="settings.register === 'custom'">人声移调（半音）<input v-model.number="settings.pitchShift" type="number" min="-24" max="24" step="1" /></label>
        </div>
      </details>
      <p v-if="error" class="settings-error" role="alert">{{ error }}</p>
    </div>
  </dialog>
</template>

<style scoped>
.singing-dialog { --console: #101724; --surface: #1c293b; --edge: #304156; --paper: #f3ebda; --mint: #7ce7d8; --amber: #e7b986;
  width: min(680px, calc(100% - 28px)); max-height: calc(100dvh - 28px); padding: 0; overflow: auto;
  color: #e9eef5; border: 1px solid #42526a; background: var(--console); border-radius: 14px; }
.singing-dialog::backdrop { background: #090e19ca; }
.singing-heading { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; justify-content: space-between;
  gap: 20px; padding: 18px 22px; border-bottom: 1px solid var(--edge); background: var(--console); }
.singing-heading h2 { margin: 0; color: var(--paper); font-size: clamp(22px, 4vw, 28px); letter-spacing: .065em; }
.singing-heading p { margin: 5px 0 0; color: var(--muted); font-size: 12px; }
.singing-heading p span { margin-inline: 4px; color: var(--mint); }
time, .level output { font-family: Consolas, monospace; color: var(--mint); }
.singing-controls { display: grid; gap: 18px; padding: 15px 22px 20px; }
.singing-controls fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
.singing-controls legend, .technical summary { margin-bottom: 9px; padding: 0; color: var(--paper); font-weight: 650; }
.voice-grid, .studio-console { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.voice-option { --voice-accent: var(--mint); display: flex; gap: 11px; align-items: center; padding: 11px 13px;
  cursor: pointer; background: #182435; border: 1px solid var(--edge); border-left: 3px solid #49586e; border-radius: 7px; }
.voice-option.male { --voice-accent: var(--amber); }
.voice-option.selected { border-color: #4c626f; border-left-color: var(--voice-accent); background: var(--surface); }
.voice-option input { margin: 0; accent-color: var(--voice-accent); }
.voice-option span { display: grid; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
.voice-option small { color: var(--voice-accent); font-size: 11px; }
.voice-option strong { font-size: 15px; }
.voice-import { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; margin-top: 8px; }
.voice-import small, .render-note, .quality-options small { color: var(--muted); font-size: 11px; }
.studio-console { gap: 18px; border-top: 1px solid var(--edge); padding-top: 14px; }
.quality-options { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; }
.quality-options button { display: grid; justify-items: center; padding-inline: 5px; gap: 3px; }
.quality-options button[aria-pressed="true"] { color: var(--mint); border-color: #57968f; background: #20393e; }
.render-note { margin: 8px 0 0; line-height: 1.45; }
.mix-panel { display: grid; gap: 5px; }
.level { display: grid; gap: 4px; font-size: 12px; }
.level span { display: flex; justify-content: space-between; gap: 6px; }
.level input { width: 100%; height: 24px; min-height: 0; padding: 0; margin: 0; accent-color: var(--mint); }
.technical { border-top: 1px solid var(--edge); padding-top: 12px; }
.technical summary { cursor: pointer; margin-bottom: 0; }
.technical-fields { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); align-items: end; gap: 9px 10px; padding-top: 10px; }
.technical-fields label { display: grid; gap: 5px; min-width: 0; font-size: 12px; }
.technical-fields input[type="number"], .technical-fields select { width: 100%; min-width: 0; }
.technical-fields .seed-toggle { display: flex; align-items: center; padding-bottom: 6px; }
.seed-toggle input { accent-color: var(--mint); }
.settings-error { margin: 0; color: #f7b2a6; font-size: 12px; }
.singing-dialog :focus-visible { outline: 2px solid var(--mint); outline-offset: 2px; }
@media (max-width: 480px) {
  .studio-console { grid-template-columns: 1fr; }
  .technical-fields { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .singing-heading, .singing-controls { padding-inline: 14px; }
}
</style>
