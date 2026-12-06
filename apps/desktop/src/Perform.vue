<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from "vue";
import { makeTrack, newWork, seconds, uid, type LyricCue, type Work } from "@momo/music-core";
import {
  pianoKeys,
  holdKey,
  strike,
  play,
  stop,
  volume,
  getVolume,
  defaultInstrument,
  instruments,
  prepareInstrument,
  resolveInstrument,
  type InstrumentId,
  type VocalPlayback,
} from "@momo/audio-engine";
import { backingFor } from "@momo/music-core/arrangement";
import PerformSettings from "./PerformSettings.vue";
import { scores, readMidi, manualScores } from "./scores";
import { readManualScore, readWorkLyricLines, readWorkLyrics, readWorkScore, readSoundScore } from "./manual-notation";
import ScorePicker from "./ScorePicker.vue";
import PlaybackSeek from "./PlaybackSeek.vue";
import ManualScore from "./ManualScore.vue";
import { message } from "./model";
import PianoSpectrum from "./PianoSpectrum.vue";
import { downloadScoreFile, exportMidi, formatLrc, parseLyrics, readLyricFile } from "./score-files";
import { publicDomainLyrics } from "./public-domain-lyrics";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { vocalMusicXml } from "./vocal-xml";
import { calibratedScore } from "./calibrated-scores";
import { editScoreLyrics, hasTimes } from "@momo/music-core/lyric-timing";
import { practiceLyric } from "./practice-lyrics";
import { loadVocalTrack } from "./vocal-track";
import { storageKey } from "./product";
const props = defineProps<{ works: Work[]; practiceWork?: Work; saveScore: (score: Work) => Promise<void> }>();
const emit = defineEmits<{ loadWorks: []; create: [] }>();
const reader = ref<InstanceType<typeof ManualScore>>();
const savedId = ref(props.practiceWork?.id ?? "");
const showKeys = ref(true);
const guardNotes = ref(false);
const white = pianoKeys.filter((k) => !k.black),
  black = pianoKeys.filter((k) => k.black);
const activeKeys = computed(() => pianoKeys.filter(k => pressed.value.has(k.pitch)));
const beams = computed(() => activeKeys.value.map(key => ({
  pitch:key.pitch,
  x:(white.filter(w => w.pitch < key.pitch).length + (key.black ? 0 : .5)) / white.length,
})));
const names = ref(false),
  labels = ref(true),
  pressed = ref(new Set<number>()),
  now = ref(""),
  time = ref(0),
  error = ref(""),
  manual = ref(0),
  tab = ref(props.practiceWork ? "我的曲谱" : "手弹曲谱");
const catalog = [
  ...manualScores.map(s => ({ name: s.name.trim(), kind: calibratedScore(s.name.trim()) ? "校准练习谱" : "键位谱", load: async () => {
    const timed=calibratedScore(s.name.trim());
    return {entries:timed?readSoundScore(timed.notes):readManualScore(s.content), lyrics:timed?.lyrics??[], units:timed?.units??[]};
  } })),
  ...scores.map(s => ({
    name: s.name.trim(), kind: s.kind, load: async () => {
      const { notes, lyrics } = await s.load();
      const timed=s.kind==="简谱" ? calibratedScore(s.name.trim(),2) : undefined;
      return { entries: readSoundScore(notes), lyrics: timed?.lyrics ?? lyrics ?? [], units:timed?.units??[] };
    }
  })),
];
const loaded = ref<ReturnType<typeof readManualScore>>([]);
const timedUnits=ref<LyricCue[]>([]);
const timedLyrics = ref<LyricCue[]>([]);
const loading = ref(false);
watch(() => catalog[manual.value], async (song, _, onCleanup) => {
  let stale = false;
  onCleanup(() => { stale = true; });
  loaded.value = [];
  timedLyrics.value = []; timedUnits.value=[];
  loading.value = true;
  error.value = "";
  try {
    const result = await song.load();
    if (!stale) {
      loaded.value = result.entries;
      timedLyrics.value = result.lyrics; timedUnits.value=result.units;
    }
  } catch (e) {
    if (!stale) error.value = message(e);
  } finally {
    if (!stale) loading.value = false;
  }
}, { immediate: true });
const published = computed(() => {
  const current = props.practiceWork;
  return current ? [current, ...props.works.filter(w => w.id !== current.id && w.notes.length)]
    : props.works.filter(w => w.notes.length);
});
const selectedWork = computed(
  () =>
    published.value.find((w) => w.id === savedId.value) ?? published.value[0],
);
const playVocalKey = storageKey("perform.with-vocal");
const playVocal = ref(localStorage.getItem(playVocalKey) === "on");
watch(playVocal, enabled => localStorage.setItem(playVocalKey, enabled ? "on" : "off"));
const availableVocal = computed(() => isTauri() && tab.value === "我的曲谱" ? selectedWork.value?.vocal : undefined);
const readerTitle = computed(() =>
  tab.value === "我的曲谱"
    ? (selectedWork.value?.title ?? "")
    : catalog[manual.value].name,
);
const entries = computed(() =>
  tab.value === "我的曲谱"
    ? selectedWork.value
      ? readWorkScore(selectedWork.value)
      : []
    : loaded.value,
);
watch(
  tab,
  (t) => {
    halt();
    if (t === "我的曲谱") emit("loadWorks");
  },
  { flush: "sync" },
);
watch([manual, savedId], halt, { flush: "sync" });
const lyricsKey = storageKey("score-lyrics");
const lyricDialog = ref<HTMLDialogElement>();
const lyricDraft = ref("");
const lyricError = ref("");
const savingLyrics = ref(false);
const lyricFileInput = ref<HTMLInputElement>();
const customLyrics = ref<Record<string, string>>(JSON.parse(localStorage.getItem(lyricsKey) ?? "{}"));
const songLyricsKey = computed(() => {
  const { name, kind } = catalog[manual.value];
  return (kind === "校准练习谱" ? "键位谱" : kind) + ":" + name;
});
const builtinLyrics = computed(() => {
  const name = catalog[manual.value].name;
  const known = manualScores.find(s => s.name.trim().toLowerCase() === name.toLowerCase() && s.lyrics?.trim());
  return known?.lyrics ?? publicDomainLyrics.get(name);
});
const practice = computed(() => practiceLyric(catalog[manual.value].name));
const sourceLyrics = computed(() => builtinLyrics.value ?? practice.value?.text);
const showingPractice = computed(() => tab.value === "手弹曲谱" && !customLyrics.value[songLyricsKey.value] &&
  !timedLyrics.value.length && !builtinLyrics.value && !!practice.value);
async function openLyricSource() {
  const url = practice.value?.source;
  if (!url) return;
  try {
    if (isTauri()) await invoke("open_lyric_source", { url });
    else window.open(url, "_blank", "noopener,noreferrer");
  } catch (reason) { error.value = message(reason); }
}
const lyricCues = computed<LyricCue[]>(() => {
  if (tab.value === "我的曲谱") {
    const work = selectedWork.value;
    return work ? readWorkLyrics(work) : [];
  }
  const override = customLyrics.value[songLyricsKey.value];
  if (override) return hasTimes(override) ? parseLyrics(override, entries.value) : [];
  if (timedLyrics.value.length) return timedLyrics.value;
  return hasTimes(sourceLyrics.value ?? "") ? parseLyrics(sourceLyrics.value!, entries.value) : [];
});
const displayedLyrics = computed(() => tab.value === "我的曲谱" && selectedWork.value
  ? readWorkLyricLines(selectedWork.value) : lyricCues.value);
const untimedText = computed(() => lyricCues.value.length ? "" : tab.value === "我的曲谱" ? selectedWork.value?.lyricText :
  (customLyrics.value[songLyricsKey.value] ?? sourceLyrics.value)?.replace(/<br\s*\/?>/gi, "\n"));
const mappedUnits = computed(() => tab.value === "我的曲谱" && selectedWork.value?.words.length ? lyricCues.value : tab.value === "手弹曲谱" && !customLyrics.value[songLyricsKey.value] ? timedUnits.value : []);
function openLyrics() {
  halt();
  lyricError.value = "";
  lyricDraft.value = tab.value === "手弹曲谱"
    ? customLyrics.value[songLyricsKey.value] ??
      (timedLyrics.value.length ? formatLrc(timedLyrics.value) :
        sourceLyrics.value?.replace(/<br\s*\/?>/gi, "\n").trim() ?? "")
    : selectedWork.value?.lyricText ?? formatLrc(displayedLyrics.value);
  lyricDialog.value?.showModal();
}
async function fillLyricDraft(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  lyricError.value = "";
  try {
    const source = await readLyricFile(file);
    if (!source.trim() || hasTimes(source) && !parseLyrics(source, entries.value).length) throw Error("文件中没有可用歌词");
    lyricDraft.value = source;
  } catch (e) {
    lyricError.value = message(e);
  }
}
const marking = ref(false), marks = ref<LyricCue[]>([]), markLines = ref<string[]>([]);
let markClock = 0;
function stopMarking() { if (marking.value) halt(); marking.value = false; }
async function startMarking() {
  markLines.value = lyricDraft.value.split(/\r?\n/).map(s=>s.replace(/^(?:\[[^\]]+\]\s*)+/,"").trim()).filter(Boolean);
  if (!markLines.value.length) { lyricError.value="先输入歌词，每行一句。"; return; }
  const notes=entries.value.flatMap(e=>e.notes);
  halt(); lyricError.value=""; marks.value=[]; marking.value=true; markClock=-1;
  try { await play(notes,60,{start:0,end:notes.reduce((max,n)=>Math.max(max,n.beat+n.length),0)},false,
    t=>{markClock=t;},()=>{marking.value=false; if(marks.value.length<markLines.value.length) lyricError.value="尚有未标记的歌词，请重新点拍。";},()=>instrument.value); }
  catch(e){stopMarking();lyricError.value=message(e);}
}
function markLine() {
  if (!marking.value || markClock<0 || (marks.value.at(-1)?.at ?? -1)>=markClock) return;
  marks.value.push({at:markClock,text:markLines.value[marks.value.length]});
  if(marks.value.length===markLines.value.length){lyricDraft.value=formatLrc(marks.value);stopMarking();}
}
async function saveLyrics() {
  if (savingLyrics.value) return;
  savingLyrics.value = true;
  lyricError.value = "";
  const value = lyricDraft.value.trim();
  try {
    const lyrics = parseLyrics(value, entries.value);
    if (value && hasTimes(value) && !lyrics.length) throw Error("请输入歌词正文或带时间戳的 LRC 歌词");
    if (tab.value === "我的曲谱") {
      if (!selectedWork.value) return;
      await props.saveScore(editScoreLyrics(selectedWork.value, value, lyrics));
    } else {
      const updated = { ...customLyrics.value };
      if (value) updated[songLyricsKey.value] = value;
      else delete updated[songLyricsKey.value];
      localStorage.setItem(lyricsKey, JSON.stringify(updated));
      customLyrics.value = updated;
    }
    lyricDialog.value?.close();
  } catch (e) {
    lyricError.value = message(e);
  } finally {
    savingLyrics.value = false;
  }
}
const preferenceKey = storageKey("perform.instrument");
const savedInstrument = localStorage.getItem(preferenceKey);
const instrument = ref<InstrumentId>(
  resolveInstrument(props.practiceWork?.mood?.instrument ?? savedInstrument ?? undefined),
);
const instrumentName = computed(() =>
  instrument.value === defaultInstrument
    ? "原生钢琴"
    : instruments.find((i) => i.id === instrument.value)!.name,
);
const loadingInstrument = ref<InstrumentId>();
const instrumentError = ref("");
let selection = 0;
async function changeInstrument(id: InstrumentId) {
  const request = ++selection;
  instrumentError.value = "";
  loadingInstrument.value = undefined;
  if (id === instrument.value) return;
  loadingInstrument.value = id;
  try {
    await prepareInstrument(id);
    if (request !== selection) return;
    instrument.value = id;
    for (const [key, held] of heldKeys) {
      held.release();
      startHeldKey(held.pitch, key);
    }
    localStorage.setItem(preferenceKey, id);
  } catch (e) {
    if (request === selection) instrumentError.value = message(e);
  } finally {
    if (request === selection) loadingInstrument.value = undefined;
  }
}
let sequence = 0;
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const heldKeys = new Map<string, { pitch: number; release: () => void }>();
function clearKeyHighlight(pitch: number) {
  if (![...heldKeys.values()].some(key => key.pitch === pitch) && !timers.has(pitch)) pressed.value.delete(pitch);
}
function tap(pitch: number) {
  pressed.value.add(pitch);
  clearTimeout(timers.get(pitch));
  timers.set(
    pitch,
    setTimeout(() => {
      timers.delete(pitch);
      clearKeyHighlight(pitch);
    }, 240),
  );
  strike(pitch, instrument.value).catch((e) => (error.value = message(e)));
}
function keyboard(e: KeyboardEvent) {
  if (
    e.repeat ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    (e.target instanceof HTMLElement &&
      e.target.closest("input,textarea,select,dialog,[role=dialog]"))
  )
    return;
  const k = pianoKeys.find(
    (k) => k.code === (e.shiftKey ? "b" : "") + e.keyCode,
  );
  if (k) {
    e.preventDefault();
    performKey(k.pitch, "key:" + e.code);
  }
}
function releaseKey(id: string) {
  const key = heldKeys.get(id);
  if (!key) return;
  heldKeys.delete(id);
  key.release();
  clearKeyHighlight(key.pitch);
}
function keyup(event: KeyboardEvent) { releaseKey("key:" + event.code); }
function releaseAllKeys() { for (const id of heldKeys.keys()) releaseKey(id); }
function pointerKey(event: PointerEvent, pitch: number) {
  if (event.button !== 0) return;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  performKey(pitch, "pointer:" + event.pointerId);
}
function pointerEnd(event: PointerEvent) { releaseKey("pointer:" + event.pointerId); }
function performKey(pitch: number, id?: string) {
  if (id && heldKeys.has(id)) return;
  const matched = reader.value?.match(pitch);
  if (guardNotes.value && !matched) return;
  if (now.value) halt();
  if (!id) { tap(pitch); return; }
  pressed.value.add(pitch);
  startHeldKey(pitch, id);
}
function startHeldKey(pitch: number, id: string) {
  const note = holdKey(pitch, instrument.value);
  heldKeys.set(id, { pitch, release: note.release });
  void note.ready.catch(reason => {
    if (heldKeys.get(id)?.release === note.release) releaseKey(id);
    error.value = message(reason);
  });
}
function finishPlayback() {
  sequence++;
  now.value = "";
  time.value = 0;
  pressed.value.clear();
}
function halt() {
  releaseAllKeys();
  stop();
  finishPlayback();
}
const readerDuration = computed(() => {
  const score = tab.value === "我的曲谱" ? selectedWork.value : undefined;
  return score?.mood?.snapshot ? seconds(score) : entries.value.flatMap(e=>e.notes).reduce((end,n)=>Math.max(end,n.beat+n.length),0);
});
async function playReader(seek?:number) {
  const from = seek ?? reader.value?.playbackStart() ?? 0;
  if (now.value && seek === undefined) {
    halt();
    return;
  }
  halt();
  const rev = sequence;
  now.value = readerTitle.value;
  time.value = from;
  error.value = "";
  try {
    const notes = entries.value.flatMap(entry => entry.notes);
    if (!notes.length) throw Error("曲谱中没有音符");
    let index = 0,
      active: typeof notes = [];
    const score = tab.value === "我的曲谱" ? selectedWork.value : undefined;
    const end = readerDuration.value;
    let vocal: VocalPlayback | undefined;
    if (score && availableVocal.value && playVocal.value) {
      try {
        vocal = await loadVocalTrack(score);
      } catch (reason) {
        if (sequence !== rev) return;
        error.value = message(reason);
        playVocal.value = false;
      }
    }
    if (sequence !== rev) return;
    await play(
      notes,
      60,
      { start: from, end },
      false,
      (b) => {
        time.value = b;
        while (index < notes.length && notes[index].beat <= b)
          active.push(notes[index++]);
        active = active.filter((n) => n.beat + n.length > b);
        pressed.value = new Set(active.map((n) => n.pitch));
      },
      finishPlayback,
      () => instrument.value,
      vocal,
      backingFor(score),
    );
  } catch (e) {
    if (sequence === rev) {
      halt();
      error.value = message(e);
    }
  }
}
const importing = ref(false);
const transferInput = ref<HTMLInputElement>();
const transferMenu = ref<HTMLDetailsElement>();
function exportScore(extension: "mid" | "lrc" | "musicxml") {
  if (transferMenu.value) transferMenu.value.open = false;
  const score = selectedWork.value;
  if (!score) return;
  error.value = "";
  try {
    const data = extension === "mid" ? exportMidi(score, lyricCues.value) : extension === "musicxml" ? vocalMusicXml(score) : formatLrc(displayedLyrics.value);
    downloadScoreFile(data, score.title, extension);
  } catch (e) {
    error.value = "导出失败 · " + message(e);
  }
}
function dismissTransfer(event: Event) {
  if (transferMenu.value?.open && !transferMenu.value.contains(event.target as Node)) {
    transferMenu.value.open = false;
  }
}
function selectFiles() {
  if (transferMenu.value) transferMenu.value.open = false;
  transferInput.value?.click();
}
function importSelected(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  if (files.length) void importFiles(files);
}
async function importFiles(files: File[]) {
  if (importing.value) return;
  importing.value = true;
  error.value = "";
  try {
    const midi = files.filter(file => /\.midi?$/i.test(file.name));
    const lyric = files.filter(file => /\.(lrc|txt)$/i.test(file.name));
    if (midi.length > 1 || lyric.length > 1 || midi.length + lyric.length !== files.length)
      throw Error("每次请选择一个 MIDI 文件、一个歌词文件，或各选一个");
    let score = selectedWork.value;
    const source = lyric[0] ? await readLyricFile(lyric[0]) : undefined;
    if (midi[0]) {
      const { notes, tracks, lyrics } = readMidi(await midi[0].arrayBuffer());
      if (!notes.length) throw Error("MIDI 文件中没有音符");
      const work = newWork();
      work.title = midi[0].name.replace(/\.midi?$/i, "") || midi[0].name;
      work.bpm = 60;
      work.midi = { lyrics };
      work.tracks = tracks.map(({ name }, index) => ({
        ...makeTrack(index), name: name.trim() || "MIDI " + (index + 1),
      }));
      work.notes = tracks.flatMap(({ notes }, index) => notes.map(note => ({
        ...note, id: uid(), track: work.tracks[index].id,
      })));
      work.bars = Math.ceil(notes.reduce((end, n) => Math.max(end, n.beat + n.length), 0) / 4);
      score = work;
    }
    if (!score) throw Error("请先选择一份「我的曲谱」，或同时导入 MIDI");
    if (source !== undefined) {
      const lyrics = parseLyrics(source, readWorkScore(score));
      if (!source.trim() || hasTimes(source) && !lyrics.length) throw Error("文件中没有可用歌词");
      score = editScoreLyrics(score, source, lyrics);
    }
    await props.saveScore(score);
    savedId.value = score.id;
    tab.value = "我的曲谱";
  } catch (e) {
    error.value = "导入失败 · " + message(e);
  } finally {
    importing.value = false;
  }
}
const previousVolume = getVolume();
onMounted(() => {
  volume(1);
  window.addEventListener("keydown", keyboard);
  window.addEventListener("keyup", keyup);
  window.addEventListener("blur", releaseAllKeys);
  document.addEventListener("pointerdown", dismissTransfer);
});
onBeforeUnmount(() => {
  selection++;
  halt();
  volume(previousVolume);
  window.removeEventListener("keydown", keyboard);
  window.removeEventListener("keyup", keyup);
  window.removeEventListener("blur", releaseAllKeys);
  document.removeEventListener("pointerdown", dismissTransfer);
  timers.forEach((t) => clearTimeout(t));
});
</script>
<template>
  <div class="heading workspace-bar instrument-bar">
    <div class="instrument-heading">
      <h1>{{ instrumentName }}</h1>
      <span class="keyboard-range">{{ pianoKeys[0].name }} — {{ pianoKeys.at(-1)?.name }}</span>
    </div>
    <div class="stage-status" :class="{ active: now || activeKeys.length }">
      <span v-if="activeKeys.length" class="active-pitches">{{ activeKeys.slice(0, 5).map(k=>k.name).join('  ') }}</span>
      <i aria-hidden="true"></i>{{ now ? '播放中' : activeKeys.length ? '演奏中' : '自由演奏' }}
    </div>
    <PerformSettings
      :instrument="instrument"
      :loading="loadingInstrument"
      :error="instrumentError"
      @choose-instrument="changeInstrument"
      v-model:labels="labels"
      v-model:names="names"
      @import-midi="importFiles([$event])"
    />
  </div>
  <section class="panel instrument">
    <div class="key-scroll">
      <PianoSpectrum :beams="beams" />
      <div class="keyboard">
        <button
          v-for="k in white"
          class="white-key"
          :aria-label="k.name"
          :class="{ down: pressed.has(k.pitch) }"
          @pointerdown="pointerKey($event, k.pitch)" @pointerup="pointerEnd"
          @pointercancel="pointerEnd" @lostpointercapture="pointerEnd"
          @keydown.enter="performKey(k.pitch)"
        >
          <span
            >{{ labels ? k.label : ""
            }}<small v-if="names">{{ k.name }}</small></span
          >
        </button>
        <button
          v-for="k in black"
          class="black-key"
          :aria-label="k.name"
          :title="k.label"
          :class="{ down: pressed.has(k.pitch) }"
          :style="{
            left:
              ((white.filter((w) => w.pitch < k.pitch).length - 0.32) /
                white.length) *
                100 +
              '%',
            width: (0.64 / white.length) * 100 + '%',
          }"
          @pointerdown="pointerKey($event, k.pitch)" @pointerup="pointerEnd"
          @pointercancel="pointerEnd" @lostpointercapture="pointerEnd"
          @keydown.enter="performKey(k.pitch)"
        ></button>
      </div>
    </div>
  </section>
  <section class="panel library">
    <div class="heading library-tools">
      <div class="switch">
        <button
          v-for="t in ['手弹曲谱', '我的曲谱']"
          :key="t"
          :class="{ sel: t === tab }"
          @click="tab = t"
        >
          {{ t }}
        </button>
      </div>
      <div v-if="tab === '手弹曲谱' || published.length" class="reader-tools">
        <ScorePicker v-if="tab === '手弹曲谱'" v-model="manual" :items="catalog" />
        <select
          v-else
          class="saved-score-select"
          :value="selectedWork?.id"
          aria-label="选择我的曲谱"
          @change="
            savedId = ($event.target as HTMLSelectElement).value;
            ($event.target as HTMLSelectElement).blur();
          "
        >
          <option v-for="w in published" :key="w.id" :value="w.id">
            {{ w.title }}{{ w.midi ? " · MIDI" : "" }}
          </option>
        </select>
        <label><input type="checkbox" v-model="showKeys" /> 显示键位</label>
        <label title="只让当前高亮音符的键位发声"><input type="checkbox" v-model="guardNotes" /> 防误操作</label>
        <label v-if="availableVocal" class="reader-vocal" :title="availableVocal.voiceName">
          <input v-model="playVocal" type="checkbox" :disabled="!!now" /> 同播人声
        </label>
        <button class="reader-play" type="button" :disabled="!entries.length" @click="playReader()">
          <svg viewBox="0 0 16 16" aria-hidden="true" width="13" height="13" fill="currentColor">
            <rect v-if="now" x="3" y="3" width="10" height="10" rx="2" />
            <path v-else d="M4 2.6Q4 1.6 5 2.1L14 7.3Q15 8 14 8.7L5 13.9Q4 14.4 4 13.4Z" />
          </svg>{{ now ? "停止" : "播放" }}
        </button>
      </div>
      <div v-if="tab === '我的曲谱' || entries.length" class="score-actions">
        <small>{{ mappedUnits.length ? '逐字已对齐' : lyricCues.length ? '已按时间标记' : '未校准' }}{{ tab === '手弹曲谱' && catalog[manual].kind === '键位谱' ? ' · 自由练习谱' : '' }}</small>
        <PlaybackSeek v-if="entries.length" :duration="readerDuration" :position="now ? time : reader?.playbackStart() ?? 0"
          style="flex:1;min-width:170px" @seek="playReader" />
        <span v-if="showingPractice" class="practice-lyric-label">原创练习词</span>
        <button v-if="tab === '手弹曲谱' && practice?.source" class="score-lyrics-edit" type="button" @click="openLyricSource">
          {{ practice.direct ? "查看原版" : "查找原版" }}
        </button>
        <details v-if="tab === '我的曲谱'" ref="transferMenu" class="score-transfer" @keydown.esc.stop="transferMenu && (transferMenu.open = false)">
          <summary>导入 / 导出</summary>
          <div class="score-transfer-actions">
            <button type="button" :disabled="importing" @click="selectFiles">导入 MIDI / 歌词…</button>
            <button type="button" :disabled="!selectedWork" @click="exportScore('mid')">导出 MIDI（含歌词）</button>
            <button type="button" :disabled="!selectedWork?.words.length" @click="exportScore('musicxml')">导出人声谱（MusicXML）</button>
            <button type="button" :disabled="!lyricCues.length" @click="exportScore('lrc')">导出歌词（LRC）</button>
          </div>
        </details>
        <button v-if="entries.length" class="score-lyrics-edit" type="button" aria-haspopup="dialog" @click="openLyrics">
          {{ lyricCues.length ? "编辑歌词" : "添加歌词" }}
        </button>
      </div>
      <input ref="transferInput" type="file" accept=".mid,.midi,.lrc,.txt" multiple hidden @change="importSelected" />
    </div>
    <ManualScore
      v-if="entries.length"
      :lyrics="displayedLyrics" :units="mappedUnits" :plain-text="untimedText"
      :show-lyrics="true"
      fit-height
      ref="reader"
      :entries="entries"
      :show-keys="showKeys"
      :title="readerTitle"
      :time="now ? time : null"
      @audition="tap"
      @stop="now && halt()"
    />
    <dialog ref="lyricDialog" class="dialog lyric-dialog" aria-labelledby="lyric-dialog-title"
      @close="stopMarking" @cancel="savingLyrics && $event.preventDefault()">
      <form @submit.prevent="saveLyrics">
        <div class="heading">
          <h2 id="lyric-dialog-title">歌词</h2>
          <button type="button" :disabled="savingLyrics" @click="lyricDialog?.close()">关闭</button>
        </div>
        <p class="lyric-dialog-song">{{ readerTitle }}</p>
        <textarea v-model="lyricDraft" aria-label="歌词正文" autofocus :disabled="savingLyrics"
          placeholder="每行一句，或粘贴带时间戳的 LRC。留空恢复原有歌词。" />
        <div class="actions"><button type="button" @click="marking ? stopMarking() : startMarking()">{{ marking ? '停止点拍' : '听谱标记句首' }}</button>
          <button v-if="marking" type="button" @click="markLine">标记第 {{ marks.length + 1 }} 句 · {{ markLines[marks.length] }}</button></div>
        <p v-if="lyricError" role="alert">{{ lyricError }}</p>
        <div class="actions">
          <button type="button" :disabled="savingLyrics" @click="lyricFileInput?.click()">导入歌词文件…</button>
          <button class="cta" :disabled="savingLyrics">保存歌词</button>
        </div>
        <input ref="lyricFileInput" type="file" accept=".lrc,.txt" hidden @change="fillLyricDraft" />
      </form>
    </dialog>
    <p v-if="!entries.length && tab === '手弹曲谱' && !error" class="score-empty">{{ loading ? "正在读取曲谱…" : "曲谱中没有音符" }}</p>
    <div v-if="!entries.length && tab === '我的曲谱'" class="score-empty">
      <p>
        {{
          selectedWork
            ? "当前作品的轨道均已静音。"
            : "在创造页生成音符并保存作品，即可在这里演奏。"
        }}
      </p>
      <button @click="emit('create')">打开创造页</button>
    </div>
    <p v-if="importing" role="status">正在导入 MIDI…</p>
    <p v-if="error" role="alert">{{ error }}</p>
  </section>
</template>
