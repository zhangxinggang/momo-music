<script setup lang="ts">
import AudioSeek from "./AudioSeek.vue";
import { computed, ref, onBeforeUnmount, shallowRef, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import type { VoiceAnalysis } from "@momo/music-core/voice-reference";
import type { SingerVoice } from "./vocal-track";
import { message } from "./model";

const props = defineProps<{ phase?: string; canSing: boolean; demo: string; rendering: boolean }>();
const emit = defineEmits<{
  close: []; stop: []; saved: [voice: SingerVoice];
  preview: [mine: boolean, reference: { wav: number[]; metadata: string }];
}>();
const file = ref<HTMLInputElement>(), name = ref("我的音色"), lyrics = ref("");
const busy = ref(""), error = ref(""), recording = ref(false), authorized = ref(false);
const separate = ref(false), auto = ref(true), start = ref(0), end = ref(0);
const source = shallowRef<AudioBuffer>(), analysis = shallowRef<VoiceAnalysis>();
const length = computed(() => source.value?.duration ?? 0);
const locked = computed(() => !!busy.value || props.rendering || recording.value);
let recorder: MediaRecorder | undefined, timer = 0, revision = 0;
const listening = ref(false);
const audio=shallowRef<HTMLAudioElement>();
let blob = "";
function stop() {
  listening.value = false;
  audio.value?.pause();
  if (blob) URL.revokeObjectURL(blob);
  blob = "";
  audio.value = undefined;
  emit("stop");
}
function cancel() {
  revision++;
  if (busy.value === "正在分析歌声") void invoke("cancel_voice_analysis").catch(() => {});
  busy.value = "";
  if (recorder?.state === "recording") recorder.stop();
  recorder?.stream.getTracks().forEach(track => track.stop());
  clearTimeout(timer);
  stop();
}
onBeforeUnmount(cancel);
function reset() {
  stop();
  analysis.value = undefined;
  error.value = "";
}
watch([start,end,separate,auto], reset);
watch(lyrics, stop);

async function decode(input: Blob) {
  reset();
  const id = ++revision;
  busy.value = "正在读取音频";
  try {
    if (input.size > 24_000_000) throw Error("请选择小于 24 MB 的音频。");
    const data = await new OfflineAudioContext(1, 1, 24000).decodeAudioData(await input.arrayBuffer());
    if (data.duration < 2 || data.duration > 120) throw Error("请选择 2 秒至 2 分钟的录音。");
    if (id !== revision) return;
    source.value = data;
    start.value = 0;
    end.value = Math.min(20, Math.floor(data.duration * 100) / 100);
    auto.value = true;
    lyrics.value = "";
  } catch (e) {
    if (id === revision) error.value = message(e);
  } finally { if (id === revision) busy.value = ""; }
}
function selectFile() {
  const input = file.value!;
  if (input.files?.length) void decode(input.files[0]);
  input.value = "";
}
async function record() {
  if (recorder?.state === "recording") { recorder.stop(); return; }
  reset();
  const id = ++revision;
  busy.value = "等待麦克风";
  let stream: MediaStream | undefined;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation:false, autoGainControl:false } });
    if (id !== revision) { stream.getTracks().forEach(t => t.stop()); return; }
    const rec = recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    rec.ondataavailable = e => chunks.push(e.data);
    rec.onstop = () => {
      rec.stream.getTracks().forEach(t => t.stop());
      clearTimeout(timer);
      recording.value = false;
      if (id === revision) void decode(new Blob(chunks, { type: rec.mimeType }));
    };
    rec.start();
    recording.value = true;
    timer = window.setTimeout(() => { if (rec.state === "recording") rec.stop(); }, 20000);
  } catch {
    stream?.getTracks().forEach(t => t.stop());
    error.value = "无法录音，请允许麦克风访问或选择本机文件。";
  } finally { if (id === revision) busy.value = ""; }
}
const bars = computed(() => {
  if (!source.value) return [];
  const pcm = source.value.getChannelData(0);
  const step = Math.floor(pcm.length / 112);
  return Array.from({length:112}, (_,i) => {
    let peak = 0;
    for (let j = i*step; j < (i+1)*step; j += 6) peak = Math.max(peak, Math.abs(pcm[j]));
    return Math.min(100, 5 + Math.sqrt(peak)*100);
  });
});
function trim(e: PointerEvent) {
  if (!e.buttons || locked.value) return;
  const el = e.currentTarget as HTMLElement;
  el.setPointerCapture(e.pointerId);
  const rect = el.getBoundingClientRect();
  const at = Math.min(length.value, Math.max(0, Math.round((e.clientX - rect.left) * length.value * 100 / rect.width) / 100));
  if (Math.abs(start.value-at) < Math.abs(end.value-at)) start.value = Math.min(at, end.value-2);
  else end.value = Math.max(at, start.value+2);
  auto.value = false;
}
function wav() {
  const src = source.value!;
  if (!Number.isFinite(start.value) || !Number.isFinite(end.value) || start.value < 0 || end.value > src.duration) throw Error("请检查选区的起点和终点。");
  const first = Math.round(start.value * 24000);
  const count = Math.min(src.length-first, Math.round((end.value-start.value)*24000));
  if (count < 48000 || count > 720000) throw Error("请把选区调整到 2–30 秒。");
  const bytes = new Uint8Array(44 + 2 * count);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("RIFF    WAVEfmt "), 0);
  bytes.set(new TextEncoder().encode("data"), 36);
  for (const [offset,n] of [[4,bytes.length-8],[16,16],[24,24000],[28,48000],[40,count*2]]) view.setUint32(offset,n,true);
  for (const [offset,n] of [[20,1],[22,1],[32,2],[34,16]]) view.setUint16(offset,n,true);
  const channels = Array.from({length:src.numberOfChannels},(_,i)=>src.getChannelData(i));
  for (let i=0; i<count; i++) {
    let x=0;
    for (const channel of channels) x+=channel[first+i];
    view.setInt16(44+2*i, Math.round(32767*Math.max(-1,Math.min(1,x/channels.length))), true);
  }
  return bytes;
}
function processed() {
  return Uint8Array.from(atob(analysis.value!.wav), c => c.charCodeAt(0));
}
async function listen(demo = false) {
  stop();
  try {
    const url = demo ? props.demo : (blob = URL.createObjectURL(new Blob([analysis.value ? processed() : wav()], {type:"audio/wav"})));
    audio.value = new Audio(url);
    const current = audio.value;
    current.onended = () => { if (current === audio.value) stop(); };
    await current.play();
    if (current === audio.value) listening.value = true;
  } catch (e) { error.value = message(e); }
}
async function analyze() {
  reset();
  const id = ++revision;
  busy.value = "正在分析歌声";
  try {
    const data = await invoke<VoiceAnalysis>("analyze_voice", {wav: Array.from(wav()), separate: separate.value, auto: auto.value});
    if (revision !== id) return;
    analysis.value = data;
    lyrics.value = data.text;
  } catch (e) {
    if (revision === id) error.value = message(e);
  } finally { if (revision === id) busy.value = ""; }
}
async function use(action: "demo" | "chorus" | "save") {
  stop();
  const id = ++revision;
  error.value = "";
  busy.value = action === "save" ? "正在保存" : "正在对齐歌词";
  try {
    const { voiceMetadata } = await import("@momo/music-core/voice-reference");
    if (id !== revision) return;
    const ref = {wav:Array.from(processed()), metadata:JSON.stringify(voiceMetadata(analysis.value!, lyrics.value))};
    if (action !== "save") emit("preview", action === "chorus", ref);
    else {
      const voice = await invoke<SingerVoice>("import_singing_voice", {name:name.value.trim(), ...ref});
      if (id === revision) emit("saved", voice);
    }
  } catch (e) { if (id === revision) error.value = message(e); }
  finally { if (id === revision) busy.value = ""; }
}
</script>

<template>
  <section class="creator">
    <div class="row"><strong>创建本机音色</strong><button type="button" :disabled="busy==='正在保存'" @click="emit('close')">返回</button></div>
    <small>只需一段录音，程序会在本机生成 JSON 标注。建议单人清唱 10–20 秒，说话录音的音准可能不稳定。</small>
    <label><input type="checkbox" v-model="authorized" :disabled="locked">这是我本人的声音或已获本人授权</label>
    <div class="row">
      <input hidden ref="file" type="file" accept="audio/*" @change="selectFile" />
      <button type="button" :disabled="locked || !authorized" @click="file?.click()">选择录音</button>
      <button type="button" :disabled="!!busy || rendering || !authorized" @click="record">{{recording ? "停止录音" : "麦克风录制"}}</button>
      <button type="button" :disabled="locked" @click="listen(true)">听跟唱示范</button>
      <button type="button" v-if="listening" @click="stop">停止</button>
    </div>
    <AudioSeek v-if="audio" :audio="audio" />
    <small>「你把音量开大一点，我想再听一遍」 · 录音最长 20 秒</small>
    <template v-if="source">
      <div class="wave" @pointerdown="trim" @pointermove="trim" title="拖动波形调整最近的选区边界">
        <i v-for="(height,i) in bars" :key="i" :style="{height:height+'%'}" :class="{on:i*length/bars.length>=start && i*length/bars.length<end}"></i>
      </div>
      <div class="row">
        <label>起点<input type="number" min="0" :max="end-2" step=".1" :disabled="locked" v-model.number="start">秒</label>
        <label>终点<input type="number" :min="start+2" :max="length" step=".1" :disabled="locked" v-model.number="end">秒</label>
        <button type="button" :disabled="locked" @click="listen()">{{analysis ? "听处理结果" : "回放选区"}}</button>
      </div>
      <div class="row">
        <label><input type="checkbox" v-model="auto" :disabled="locked">自动截取乐句</label>
        <label><input type="checkbox" v-model="separate" :disabled="locked">分离伴奏</label>
        <button type="button" class="cta" :disabled="!authorized || locked" @click="analyze">分析音色</button>
      </div>
    </template>
    <template v-if="analysis">
      <small>已取 {{(start+analysis.start).toFixed(2)}} 秒起的 {{(analysis.f0.length/50).toFixed(2)}} 秒 · 有声帧 {{analysis.voiced}}%</small>
      <small>{{ analysis.text ? '已识别歌词，试唱或保存时会自动对齐音高与时长。' : '未识别出歌词，请填入实际唱出的汉字或换一段更清晰的清唱。' }}</small>
      <label>校对歌词<input class="wide" v-model="lyrics" :disabled="locked" placeholder="输入实际唱出的汉字"></label>
      <label>音色名称<input class="wide" v-model="name" :disabled="locked" maxlength="80"></label>
      <div class="row" v-if="!phase">
        <button type="button" :disabled="locked || !authorized" @click="use('demo')">试听样句</button>
        <button type="button" :disabled="locked || !authorized || !canSing" @click="use('chorus')">试唱副歌</button>
        <button type="button" class="cta" :disabled="locked || !authorized || !name.trim()" @click="use('save')">保存音色</button>
      </div>
    </template>
    <div class="row" role="status" v-if="busy || phase">
      {{busy || phase}}
      <button v-if="phase || busy === '正在分析歌声'" type="button" @click="cancel">停止</button>
    </div>
    <span v-if="error" role="alert">{{ error }}</span>
  </section>
</template>
<style scoped>
.creator { display:grid; gap:13px; min-width:0; }
.row,.creator label { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin:0; }
.row:first-child { justify-content:space-between; }
.creator button { padding:7px 12px; font-size:13px; }
.creator input[type=number] { width:78px; padding:6px; }
.wide { flex:1; }
.wave { display:flex; align-items:center; gap:2px; height:78px; background:#172333; padding-block:5px; touch-action:none; cursor:ew-resize; }
.wave i { flex:1; background:#43506a; pointer-events:none; }
.wave .on { background:var(--mint); }
[role=status] { color:var(--mint); }
[role=alert] { color:#f7b2a6; }
</style>
