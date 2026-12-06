<script setup lang="ts">
import { computed, ref, onBeforeUnmount, onMounted, watch } from "vue";
import CurveEditor from "@momo/curve-editor";
import InstrumentPicker from "./InstrumentPicker.vue";
import { profileFor, chartDate, coverage, knownLyric } from "@momo/music-core/pop";
import { arrange, backingFor } from "@momo/music-core/arrangement";
import BandSettings from "./BandSettings.vue";
import PlaybackSeek from "./PlaybackSeek.vue";
import MoodCanvas from "./MoodCanvas.vue";
import MoodSnapshot from "./MoodSnapshot.vue";
import StudioHistory from "./StudioHistory.vue";
import SongTitle from "./SongTitle.vue";
import { draftLines, initialTitle, recommendTitles, scoreLines } from "@momo/music-core/song-title";
import StudioConversation from "./StudioConversation.vue";
import SingingSettings from "./SingingSettings.vue";
import PromptInput from "./ai-elements/PromptInput.vue";
import { presentHistoryTurns, scoreReply, type StudioTurn } from "./studio-conversation";
import {
  makeTrack,
  clamp,
  notePrompt,
  parseNotes,
  alignLyricLines,
  LyricResponseError,
  seconds,
  type VocalTrack,
  type Span,
  type Work,
  type Stroke,
  totalBeats,
} from "@momo/music-core";
import { clockLabel, composeMoodScore, maxMoodDuration, maxMoodTempoMultiplier, MoodResponseError, moodPrompt, moodTempoMultiplier, parseMoodScore, planMoodScore, previewMoodBpm } from "@momo/music-core/mood";
import { activeCurve, scoreDrawing, snapshotDrawing, syncPerformanceCurve, moodTimeline, moodInputSignature, type CurveInput } from "@momo/music-core/mood-curve";
import { fitSongLyrics, localSongLyrics, parseSongLyrics, planLyrics, songLyricPrompt, suppliedLyricLines } from "@momo/music-core/lyrics";
import { composeLyricScore, lyricScorePrompt, parseLyricScore, parsePolishedLyrics, planLyricScore, polishLyricPrompt, tidyLyricDraft } from "@momo/music-core/lyric-score";
import { readWorkLyricLines } from "./manual-notation";
import { instruments, play, playMaster, prepareInstrument, resolveInstrument, stop, strike, volume, type InstrumentId, type VocalPlayback } from "@momo/audio-engine";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { listModelHistory, modelRequest, message, type MusicTask, type Profile } from "./model";
import { loadMasterTrack, loadVocalTrack, readSingerSettings, singerOptions, singerSettingsKey } from "./vocal-track";
import { storageKey } from "./product";
const work = defineModel<Work>({ required: true });
const props = defineProps<{ profile?: Profile; library: Work[] }>(),
  emit = defineEmits<{ settings: []; saved: []; fresh: []; busy: [boolean]; practice: [] }>();
const track = ref(work.value.tracks[0].id),
  mode = ref<"draw" | "move">("draw"),
  rangeMode = ref(false),
  first = ref(1),
  last = ref(work.value.bars);
const job = ref(""),
  status = ref(""),
  beat = ref(-1),
  playing = ref(false),
  loop = ref(false),
  gain = ref(0.82),
  solo = ref(""),
  active = ref<"notes" | "words" | "settings">("notes");
const studioRoot = ref<HTMLElement>();
const mood = computed(() => work.value.mood);
const waveform = computed(() => mood.value?.drawMode === "waveform");
function changeDrawing(change: Partial<CurveInput>) {
  const draft = mood.value;
  if (!draft) return;
  if (playing.value) halt();
  if (draft.snapshot && change.curve && draft.curve !== change.curve) draft.snapshot.autoCurve = false;
  Object.assign(draft, change);
  status.value = "";
}
const existingTitles = computed(() => props.library.filter(w => w.id !== work.value.id).map(w => w.title));
function chooseTitle(title: string) {
  if (title === work.value.title) return;
  checkpoint();
  work.value.title = title;
}
const promptDraft = computed({
  get: () => active.value === "words" ? work.value.lyricPrompt : work.value.prompt,
  set: (text: string) => {
    if (active.value === "words") work.value.lyricPrompt = text;
    else work.value.prompt = text;
  },
});
const submitLabel = computed(() => active.value === "notes"
  ? (waveform.value ? "生成曲谱并配词" : mood.value ? "生成曲谱" : "生成音符")
  : (mood.value ? "为曲谱配词" : "为当前轨道配词"));
const moodTab = ref<"draw" | "score">("draw");
const moodInstrument = computed(() => resolveInstrument(mood.value?.instrument));
const popProfile = computed(() => mood.value && profileFor(mood.value, work.value.prompt || mood.value.snapshot?.creativeIntent));
function togglePop() {
  const draft = mood.value!;
  draft.pop = draft.pop ? undefined : { strength: 75, seed: 1 };
}
const moodDuration = computed(() => mood.value?.durationSeconds ?? 0);
const tempoRate = computed(() => moodTempoMultiplier(mood.value?.tempoMultiplier));
const nextBpm = computed(() => mood.value
  ? Math.round(previewMoodBpm(mood.value, work.value.prompt.trim() || mood.value.snapshot?.creativeIntent || "")) : 0);
const staleMood = computed(() => {
  const draft = mood.value;
  const snapshot = draft?.snapshot;
  // The snapshot records the instrument used for composition. Playback can change independently.
  return !!draft && !!snapshot && (waveform.value !== !!snapshot.waveform ||
    snapshot.inputSignature !== undefined && snapshot.inputSignature !== moodInputSignature({ ...draft, instrument: snapshot.instrument }) ||
    snapshot.lyricSource !== undefined && tidyLyricDraft(draft.lyricDraft ?? "") !== snapshot.lyricSource);
});
const thinkingKey = storageKey("creator-thinking");
const thinkingEnabled = ref(localStorage.getItem(thinkingKey) !== "off");
watch(thinkingEnabled, value => localStorage.setItem(thinkingKey, value ? "on" : "off"));
const scoreTime = computed(() => playing.value ? Math.max(0, beat.value) * 60 / work.value.bpm : null);
const singing = ref(false);
const singingError = ref("");
const snapshotFinished = ref(false);
const singingSettings = ref<InstanceType<typeof SingingSettings>>();
const singerSettings = ref(readSingerSettings());
watch(singerSettings, value => localStorage.setItem(singerSettingsKey, JSON.stringify(value)), { deep: true, flush: "sync" });
const withVocal = ref(true);
const vocalProgress = ref({ completed: 0, total: 0 });
const vocalElapsed = ref(0);
const singingStatus = computed(() => {
  const { completed, total } = vocalProgress.value;
  return `${total && completed < total ? `正在合成 ${completed} / ${total} 个乐句` : total ? "正在写入人声轨" : "正在准备歌声模型"} · ${clockLabel(vocalElapsed.value)}`;
});
function vocalScore(work: Work) {
  return JSON.stringify([work.bpm, work.bars, work.notes.map(({ id, beat, pitch, length }) => [id, beat, pitch, length]), work.words]);
}
watch(() => work.value.vocal ? [work.value, vocalScore(work.value)] as const : undefined, (next, previous) => {
  if (next && previous && next[0] === previous[0] && next[1] !== previous[1]) work.value.vocal = undefined;
});
let singingCancelled = false;
// An exported mix is bound to the saved instrumentation. Keep the dry
// vocal editable when one of the backing tracks changes.
watch(() => {
  const w = work.value;
  return w.vocal?.masterId ? [w, JSON.stringify([w.mood?.instrument, w.mood?.band, w.arrangement,
    w.notes.map(n=>n.velocity),w.tracks,w.sections])] as const : undefined;
}, (next, previous) => {
  if (next && previous && next[0] === previous[0] && next[1] !== previous[1] && work.value.vocal) {
    delete work.value.vocal.masterId;
    halt();
  }
});
const loadingInstrument = ref<InstrumentId>();
const instrumentError = ref("");
let instrumentRevision = 0;
async function chooseMoodInstrument(id: InstrumentId) {
  if (!mood.value) return;
  const revision = ++instrumentRevision;
  loadingInstrument.value = id;
  instrumentError.value = "";
  try {
    await prepareInstrument(id);
    if (revision === instrumentRevision && mood.value) mood.value.instrument = id;
  } catch (e) {
    if (revision === instrumentRevision) instrumentError.value = "音色载入失败 · " + message(e);
  } finally {
    if (revision === instrumentRevision) loadingInstrument.value = undefined;
  }
}
function changeDuration(event: Event, unit: 1 | 60) {
  if (!mood.value) return;
  const input = event.target as HTMLInputElement;
  const value = Math.max(0, Math.floor(input.valueAsNumber || 0));
  const other = unit === 60 ? moodDuration.value % 60 : Math.floor(moodDuration.value / 60) * 60;
  mood.value.durationSeconds = clamp(other + (unit === 60 ? value * 60 : Math.min(value, 59)), 0, maxMoodDuration);
  input.value = String(unit === 60 ? Math.floor(mood.value.durationSeconds / 60) : mood.value.durationSeconds % 60);
}
function changeMoodTempo(value: number) {
  if (mood.value) mood.value.tempoMultiplier = moodTempoMultiplier(value);
}
const editor = ref<InstanceType<typeof CurveEditor>>();
const historyDialog = ref<InstanceType<typeof StudioHistory>>();
const conversations = ref<Record<MusicTask, StudioTurn[]>>({ notes: [], words: [] });
const pending = ref<StudioTurn>();
const generationTab = ref<MusicTask>();
let historyRevision = 0;
let historyRead = Promise.resolve();
async function refreshHistory() {
  if (!isTauri()) return;
  const revision = ++historyRevision;
  try {
    const turns = await listModelHistory(work.value.id);
    if (revision === historyRevision) {
      conversations.value = {
        notes: presentHistoryTurns(turns.notes, "notes"),
        words: presentHistoryTurns(turns.words, "words"),
      };
    }
  } catch (e) {
    if (revision === historyRevision && !status.value) status.value = "读取对话历史失败 · " + message(e);
  }
}
const currentConversation = computed<StudioTurn[]>(() => {
  const kind = active.value;
  if (kind === "settings") return [];
  const turns = conversations.value[kind];
  return generationTab.value === kind && pending.value ? [...turns, pending.value] : turns;
});
const chatTabs = [
  { key: "notes", label: "曲线作曲" },
  { key: "words", label: "旋律配词" },
  { key: "settings", label: "参数" },
] as const;
function chatLabel(tab: typeof chatTabs[number]) {
  if (!mood.value) return tab.label;
  return tab.key === "notes" ? "创作" : tab.key === "settings" ? "设置" : tab.label;
}
function selectMoodTab(event: KeyboardEvent) {
  moodTab.value = event.key === "Home" ? "draw" : event.key === "End" ? "score" :
    moodTab.value === "draw" ? "score" : "draw";
  document.getElementById("mood-tab-" + moodTab.value)?.focus();
}
function selectTab(event: KeyboardEvent) {
  const index = chatTabs.findIndex(tab => tab.key === active.value);
  const next = event.key === "Home" ? 0 : event.key === "End" ? 2 :
    (index + (event.key === "ArrowRight" ? 1 : -1) + chatTabs.length) % chatTabs.length;
  active.value = chatTabs[next].key;
  document.getElementById("studio-tab-" + active.value)?.focus();
}
function zoomShortcut(event: KeyboardEvent) {
  if (!editor.value || !event.ctrlKey || event.altKey || !studioRoot.value?.getClientRects().length ||
    document.querySelector("[aria-modal=true], dialog[open]")) return;
  const steps = ["+", "="].includes(event.key) ? 1 : ["-", "_"].includes(event.key) ? -1 : 0;
  if (!steps) return;
  event.preventDefault();
  editor.value.zoomBy(steps);
}
const history = ref<string[]>([]),
  dirty = ref(false),
  saved = ref(JSON.stringify(work.value));
const current = computed(
  () =>
    work.value.tracks.find((t) => t.id === track.value) ?? work.value.tracks[0],
);
const range = computed<Span>(() =>
  rangeMode.value
    ? { start: (first.value - 1) * 4, end: last.value * 4 }
    : { start: 0, end: totalBeats(work.value) },
);
const melody = computed(() =>
  work.value.notes
    .filter((n) => n.track === current.value.id)
    .sort((a, b) => a.beat - b.beat),
);
let cancel: (() => Promise<unknown>) | undefined;
let playbackRevision = 0;
function finishPlayback() {
  playbackRevision++;
  playing.value = false;
  beat.value = -1;
  snapshotFinished.value = false;
}
function halt() {
  stop();
  finishPlayback();
}
function checkpoint() {
  history.value.push(JSON.stringify(work.value));
  if (history.value.length > 40) history.value.shift();
  halt();
}
function undo() {
  const previous = history.value.pop();
  if (previous) {
    halt();
    work.value = JSON.parse(previous);
    track.value = current.value.id;
  }
}
function addTrack() {
  checkpoint();
  let index = 1;
  let t = makeTrack(index);
  while (work.value.tracks.some((existing) => existing.name === t.name))
    t = makeTrack(++index);
  work.value.tracks.push(t);
  track.value = t.id;
}
function removeTrack(id: string) {
  const w = work.value;
  const index = w.tracks.findIndex((t) => t.id === id);
  if (job.value || index <= 0) return;
  checkpoint();
  w.tracks.splice(index, 1);
  w.notes = w.notes.filter((n) => n.track !== id);
  const remaining = new Set(w.notes.map((n) => n.id));
  w.words = w.words
    .map((w) => ({ ...w, notes: w.notes.filter((id) => remaining.has(id)) }))
    .filter((w) => w.notes.length);
  if (track.value === id) track.value = w.tracks[index - 1].id;
  if (solo.value === id) solo.value = "";
}
function addStroke(s: Stroke) {
  checkpoint();
  current.value.curves.push(s);
  work.value.bars = Math.max(
    work.value.bars,
    Math.floor(s.points.at(-1)!.beat / 4) + 1,
  );
}
function moveStroke(id: string, b: number, p: number) {
  const c = current.value.curves.find((c) => c.id === id);
  if (!c) return;
  checkpoint();
  const pitches = c.points.map((v) => v.pitch);
  b = Math.max(b, -c.points[0].beat);
  p = clamp(p, 36 - Math.min(...pitches), 96 - Math.max(...pitches));
  c.points = c.points.map((v) => ({ beat: v.beat + b, pitch: v.pitch + p }));
  work.value.bars = Math.max(
    work.value.bars,
    Math.floor(c.points.at(-1)!.beat / 4) + 1,
  );
}
function moveNote(id: string, b: number, p: number) {
  const n = work.value.notes.find((n) => n.id === id);
  if (!n) return;
  checkpoint();
  n.beat = Math.max(n.beat + b, 0);
  work.value.bars = Math.max(
    work.value.bars,
    Math.ceil((n.beat + n.length) / 4),
  );
  n.pitch = clamp(n.pitch + p, 36, 96);
}
const minimumBars = computed(() => {
  let count = 1;
  for (const t of work.value.tracks)
    for (const c of t.curves) {
      const last = c.points.at(-1);
      if (last) count = Math.max(count, Math.floor(last.beat / 4) + 1);
    }
  for (const n of work.value.notes)
    count = Math.max(count, Math.ceil((n.beat + n.length) / 4));
  return count;
});
function changeBars(e: Event) {
  const field = e.target as HTMLInputElement;
  const count = Math.max(minimumBars.value, Math.floor(field.valueAsNumber));
  if (Number.isSafeInteger(count) && count !== work.value.bars) {
    checkpoint();
    work.value.bars = count;
  }
  field.value = String(work.value.bars);
}
function cleanTrack() {
  if (!current.value.curves.length) return;
  checkpoint();
  current.value.curves = [];
}
function resetForWork() {
  halt();
  track.value = work.value.tracks[0].id;
  solo.value = "";
  history.value = [];
  first.value = 1;
  last.value = work.value.bars;
  rangeMode.value = false;
  moodTab.value = mood.value?.snapshot ? "score" : "draw";
  instrumentRevision++;
  instrumentError.value = "";
  loadingInstrument.value = undefined;
  active.value = "notes";
  saved.value = JSON.stringify(work.value);
  dirty.value = false;
  status.value = "";
  conversations.value = { notes: [], words: [] };
  historyRead = refreshHistory();
}
watch(() => work.value.id, () => {
  if (singing.value) void cancelSinging();
  singingError.value = "";
  resetForWork();
});
watch(moodTab, () => {
  // The two tabs share the same song clock. A style preview has none.
  if (playing.value && beat.value < 0) halt();
});
watch(
  work,
  () => {
    dirty.value = saved.value !== JSON.stringify(work.value);
  },
  { deep: true },
);
watch(
  () => work.value.bars,
  (b) => {
    first.value = clamp(first.value, 1, b);
    last.value = clamp(last.value, first.value, b);
  },
);
watch([job, singing], ([j, rendering]) => emit("busy", Boolean(j) || rendering), { flush: "sync" });
async function listen(span = range.value, only = solo.value, vocal?: VocalPlayback) {
  halt();
  const revision = playbackRevision;
  const ns = work.value.notes.filter(
    (n) =>
      (!only || n.track === only) &&
      !work.value.tracks.find((t) => t.id === n.track)?.muted,
  );
  if (!(mood.value && (vocal || ns.length)) && !ns.some((n) => n.beat < span.end && n.beat + n.length > span.start)) {
    status.value = "当前试听范围没有可播放的音符";
    return;
  }
  playing.value = true;
  beat.value = span.start;
  try {
    await play(
      ns,
      work.value.bpm,
      span,
      !mood.value && loop.value,
      (b) => (beat.value = b),
      () => {
        finishPlayback();
        snapshotFinished.value = !!mood.value && span.end >= totalBeats(work.value);
      },
      () => moodInstrument.value,
      vocal,
      only ? undefined : backingFor(work.value),
    );
  } catch (e) {
    if (revision === playbackRevision) {
      halt();
      status.value = message(e);
    }
  }
}
function seekSelection(seconds:number) {
  const {start,end}=range.value;
  void listen({start:start+seconds*work.value.bpm/60,end});
}
async function playSnapshot(from: number, master = false) {
  halt();
  const current = work.value;
  const start = from * work.value.bpm / 60;
  const revision = playbackRevision;
  if (master && current.vocal?.masterId) {
    singingError.value = "";
    playing.value = true;
    beat.value = start;
    try {
      const audio = await loadMasterTrack(current);
      if (revision !== playbackRevision) return;
      await playMaster(audio, from, seconds => { beat.value = seconds * current.bpm / 60; }, () => {
        finishPlayback();
        snapshotFinished.value = true;
      });
    } catch (e) {
      if (revision !== playbackRevision) return;
      halt();
      singingError.value = "无法播放成品母带，请选择实时合奏。" + message(e);
    }
    return;
  }
  let vocal: VocalPlayback | undefined;
  if (withVocal.value && current.vocal) {
    try {
      vocal = await loadVocalTrack(current, singerSettings.value);
    } catch (e) {
      if (revision !== playbackRevision) return;
      singingError.value = message(e);
      withVocal.value = false;
    }
  }
  if (revision === playbackRevision) await listen({ start, end: totalBeats(current) }, "", vocal);
}
async function renderSinging() {
  if (job.value || singing.value) return;
  singingError.value = "";
  if (!isTauri()) {
    singingError.value = "请在 Momo Music 桌面端合成整曲人声。";
    return;
  }
  halt();
  const current = work.value;
  const source = vocalScore(current);
  singingCancelled = false;
  singing.value = true;
  vocalProgress.value = { completed: 0, total: 0 };
  vocalElapsed.value = 0;
  const startedAt = performance.now();
  const clock = window.setInterval(() => { vocalElapsed.value = (performance.now() - startedAt) / 1000; }, 1000);
  try {
    const { singingForVoice } = await import("@momo/music-core/singing");
    if (singingCancelled) return;
    const segments = singingForVoice(current, singerSettings.value);
    vocalProgress.value = { completed: 0, total: segments.length };
    const progress = new Channel<{ completed: number; total: number }>(value => { vocalProgress.value = value; });
    const recording = await invoke<VocalTrack>("render_singing", {
      workId: current.id, durationMs: Math.round(seconds(current) * 1000),
      segments, options: singerOptions(singerSettings.value), progress,
    });
    if (!singingCancelled && work.value === current && source === vocalScore(current)) {
      work.value.vocal = singerSettings.value.cantonese ? {...recording,voiceName:recording.voiceName+" · 粤语"} : recording;
      withVocal.value = true;
    }
  } catch (e) {
    if (!singingCancelled) singingError.value = message(e);
  } finally {
    window.clearInterval(clock);
    singing.value = false;
  }
}
async function cancelSinging() {
  singingCancelled = true;
  try {
    await invoke("cancel_singing");
  } catch (e) {
    singingError.value = message(e);
  }
}
function auditionSnapshot(pitch: number) {
  const revision = playbackRevision;
  void strike(pitch, moodInstrument.value).catch(e => {
    if (revision === playbackRevision) status.value = message(e);
  });
}
async function auditionStyle() {
  if(!mood.value) return;
  if(playing.value){halt();return;}
  const d={...mood.value,durationSeconds:16};
  const intent = work.value.prompt || d.snapshot?.creativeIntent || "";
  const score = composeMoodScore(d, current.value.id, intent);
  const sample: Work = { ...work.value, ...score, mood: { ...d, snapshot: undefined }, words: [], scoreLyrics: undefined, arrangement: undefined };
  const span=score.sections.find(s=>s.role==="chorus")??{start:0,end:8};
  const sampleEnd = Math.min(score.bars * 4, span.start + 8);
  const sampleStart = Math.max(0, sampleEnd - 8);
  halt();playing.value=true;
  try {await play(score.notes,score.bpm,{start:sampleStart,end:sampleEnd},false,()=>{},finishPlayback,
    ()=>moodInstrument.value,undefined,backingFor(sample));}
  catch(e){halt();status.value=message(e);}
}
function rebuildBand() {
  if (playing.value) halt();
  work.value.arrangement = arrange(work.value);
}
function listenWord(ids: string[]) {
  const ns = work.value.notes.filter((n) => ids.includes(n.id));
  if (ns.length)
    void listen(
      {
        start: Math.min(...ns.map((n) => n.beat)),
        end: Math.max(...ns.map((n) => n.beat + n.length)),
      },
      ns[0].track,
    );
}
function lit(ids: string[]) {
  return (
    playing.value &&
    work.value.notes.some(
      (n) =>
        ids.includes(n.id) &&
        beat.value >= n.beat &&
        beat.value < n.beat + n.length,
    )
  );
}
async function generate(text: string, withLyrics = false, lyricAction?: "polish" | "compose") {
  if (job.value || singing.value || active.value === "settings") return;
  status.value = "";
  const lyrics = active.value === "words" && !lyricAction,
    span = { ...range.value };
  const previous = !lyrics && mood.value;
  // Analysis describes the previous performance, not a direction for the next one.
  const draft = previous && previous.drawMode !== "waveform" && previous.snapshot?.autoCurve && lyricAction !== "polish"
    ? { ...previous, curve: [] } : previous;
  const lyricDraft = lyricAction && draft ? tidyLyricDraft(draft.lyricDraft ?? "") : "";
  if (lyricAction && !lyricDraft) { status.value = "请先填写歌词草稿。"; return; }
  if (lyricAction && lyricDraft.length > 2400) { status.value = "歌词草稿最多 2400 字符。"; return; }
  if (draft && draft.drawMode === "waveform" && lyricAction !== "polish" && activeCurve(draft).length < 2) {
    moodTab.value = "draw";
    status.value = "请先从左向右画一段音乐波形，或选用下方的波形示例。";
    return;
  }
  if (!lyricAction && draft && activeCurve(draft).length < 2 && !draft.scene.trim() && !text.trim() && !draft.snapshot?.creativeIntent) {
    moodTab.value = "draw";
    status.value = "请画一条状态曲线，或填写场景、创作描述。";
    return;
  }
  if (draft && lyricAction !== "polish" && (!Number.isInteger(draft.durationSeconds) || draft.durationSeconds < 1 || draft.durationSeconds > maxMoodDuration)) {
    active.value = "settings";
    status.value = "请设置 1 秒至 10 分钟的曲谱时长。";
    return;
  }
  if (
    !lyrics && !draft &&
    !work.value.tracks.some((t) =>
      t.curves.some(
        (c) =>
          c.points[0].beat < span.end && c.points.at(-1)!.beat >= span.start,
      ),
    )
  ) {
    status.value = "请先在所选范围画一条曲线";
    return;
  }
  if (lyrics && !melody.value.length) {
    status.value = mood.value ? "请先生成曲谱。" : "请选择有音符的轨道。";
    return;
  }
  if (!props.profile && !lyrics && !draft) {
    status.value = "请先设置模型，再生成。";
    emit("settings");
    return;
  }
  halt();
  const taskType = active.value;
  generationTab.value = taskType;
  job.value = lyricAction === "polish" ? "正在完善歌词" : lyrics ? "正在配词" : draft ? "正在生成曲谱" : "正在生成音符";
  const instrument = moodInstrument.value;
  const field = lyrics || lyricAction ? "lyricPrompt" : "prompt";
  const userPrompt = text.trim() || (lyricAction === "polish" ? "完善歌词草稿" : lyricAction === "compose" ? "根据歌词生成曲谱" : lyrics ? "根据曲谱生成歌词"
    : draft ? draft.scene.trim() || (waveform.value ? "根据音乐波形生成曲谱" : "根据状态曲线生成曲谱") : "根据画布上的曲线生成音符");
  work.value[field] = "";
  pending.value = { prompt: userPrompt, status: job.value + "…", state: "working" };
  const exchange = pending.value;
  const profile = props.profile;
  const instrumentName = instruments.find(item => item.id === instrument)!.name;
  const isCancelled = () => exchange.state === "cancelled";
  const request = (prompt: string, phaseStatus?: string, kind = taskType) => {
    if (!profile) throw Error("请先设置模型。");
    if (phaseStatus) exchange.status = phaseStatus;
    const task = modelRequest(
      profile.id,
      prompt,
      (output) => {
        if (exchange.state !== "working") return;
        if (phaseStatus) return;
        if (output.type === "delta") {
          exchange.status = kind === "words" ? "正在生成歌词…" : "正在生成曲谱…";
        } else if (output.type === "reset") {
          exchange.status = "模型正在重试…";
        } else {
          exchange.status = output.type === "thinking" ? "模型正在整理结果…" : "等待模型响应…";
        }
      },
      { workId: work.value.id, kind },
      thinkingEnabled.value,
    );
    cancel = task.cancel;
    return task.result;
  };
  async function readWithRetry<T>(raw: string, parse: (reply: string) => T, retryPrompt: () => string) {
    try {
      return parse(raw);
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof LyricResponseError || error instanceof MoodResponseError)) throw error;
      const retried = await request(retryPrompt(), "正在重新生成乐句…");
      if (!isCancelled()) return parse(retried);
    }
  }
  async function writeLyrics(notes: typeof melody.value, intent: string, composition = work.value) {
    const snapshot = composition.mood?.snapshot;
    const context = {
      cantonese: singerSettings.value.cantonese,
      pop: composition.mood && profileFor(composition.mood, snapshot?.creativeIntent),
      bpm: composition.bpm, key: composition.key, scene: snapshot?.scene ?? composition.mood?.scene,
      interpretation: snapshot?.interpretation, compositionIntent: snapshot?.creativeIntent,
    };
    const original = suppliedLyricLines(intent);
    if (original.length) {
      const phrases=planLyrics(notes,composition.sections).filter(s=>s.role!=="intro" && s.role!=="outro");
      if(!phrases.length) throw Error("当前范围没有人声乐句。");
      if(original.length>phrases.length) throw Error("歌词行数超过可用乐句，请扩大配词范围或使用按歌词作曲。");
      const words=original.flatMap((line,i)=>{
        const group=alignLyricLines([line],phrases[i].notes);
        if(i+1<original.length && group.length)group[group.length-1].text+="\n";
        return group;
      });
      return {lines:original,words,status: context.pop && original.some(knownLyric)
        ? "原词已保留 · 部分歌词与参考片段相近" : "歌词已按乐句对齐"};
    }
    const drawing = composition.mood && scoreDrawing(composition.mood);
    const slots = planLyrics(notes, composition.sections, drawing ? {
      timeline: moodTimeline(drawing), drawMode: drawing.drawMode, curve: activeCurve(drawing),
      beats: totalBeats(composition), pop: context.pop,
    } : undefined);
    let lines;
    let modelIssue = "";
    try {
      if (profile) {
        const { mandarinPhones, cantonesePhones } = await import("@momo/music-core/singing");
        if (isCancelled()) return;
        const parse = (reply: string) => {
          const draft = parseSongLyrics(reply, slots);
          if ([...draft.values()].some(knownLyric)) throw new LyricResponseError("歌词与参考片段过近，请改写。");
          (singerSettings.value.cantonese ? cantonesePhones : mandarinPhones)([...draft.values()].join("\n"));
          return draft;
        };
        const raw = await request(songLyricPrompt(slots, intent, context), undefined, "words");
        if (isCancelled()) return;
        let revision: Parameters<typeof songLyricPrompt>[3];
        try {
          revision = { draft: parse(raw) };
          lines = revision.draft;
        } catch (error) {
          const issue = message(error);
          if (!(error instanceof SyntaxError || error instanceof LyricResponseError)) throw error;
          revision = { issue: error instanceof SyntaxError ? "上次回复缺少完整的歌词数据。" : issue };
        }
        const final = await request(songLyricPrompt(slots, intent, context, revision),
          "draft" in revision ? "正在润色歌词…" : "正在重新生成歌词…", "words");
        if (isCancelled()) return;
        lines = parse(final);
      }
    } catch (reason) {
      modelIssue=message(reason);
      if (isCancelled()) return;
    }
    if (isCancelled()) return;
    const fitted = fitSongLyrics(slots, lines ?? localSongLyrics(slots, intent, context));
    if (!fitted.words.length) throw Error("当前乐句太短，无法配词。请增加时长后重新生成曲谱。");
    return { ...fitted,
      status: lines ? (modelIssue ? "已保留模型初稿 · 润色未完成" : "歌词已生成") : modelIssue ? "模型未返回可唱歌词 · 本地模板草稿" : "本地模板草稿" };
  }
  try {
    await historyRead;
    if (isCancelled()) return;
    if (draft && lyricAction === "polish") {
      if (profile) {
        const raw = await request(polishLyricPrompt(lyricDraft, text, draft.scene,singerSettings.value.cantonese), "正在完善歌词…", "words");
        if (isCancelled()) return;
        draft.lyricDraft = parsePolishedLyrics(raw);
      } else draft.lyricDraft = lyricDraft;
      Object.assign(exchange, { status: profile ? "歌词草稿已完善" : "歌词分行已整理 · 本地", body: draft.lyricDraft });
    } else if (draft && lyricAction === "compose") {
      const plan = planLyricScore(draft, lyricDraft, text);
      const track = current.value.id;
      let arranged;
      if (profile) {
        try {
          const raw = await request(lyricScorePrompt(plan, draft.scene, text), "正在按歌词生成曲谱…", "notes");
          if (!isCancelled()) arranged = parseLyricScore(raw, plan, track);
        } catch {
          if (isCancelled()) return;
        }
      }
      if (isCancelled()) return;
      const local = !arranged;
      const { interpretation, ...score } = arranged ?? composeLyricScore(plan, track);
      checkpoint();
      work.value = { ...work.value, ...score, scoreLyrics: undefined, vocal: undefined,
        mood: { ...draft, lyricDraft, snapshot: { pop: plan.pop, interpretation, instrument, creativeIntent: text.trim() || undefined,
          scene: draft.scene, timeline: plan.timeline, ...snapshotDrawing(draft), lyricSource: lyricDraft } } };
      moodTab.value = "score";
      Object.assign(exchange, scoreReply(score.notes.length, interpretation), { openScore: true,
        status: local ? "已在本地按歌词作曲" : "已按歌词生成曲谱" });
    } else if (lyrics) {
      const notes = melody.value;
      const lyricsResult = await writeLyrics(notes, text);
      if (!lyricsResult || isCancelled()) return;
      checkpoint();
      const ids = new Set(notes.map((n) => n.id));
      work.value.words = [
        ...work.value.words.filter((w) => !w.notes.some((id) => ids.has(id))),
        ...lyricsResult.words,
      ];
      work.value.scoreLyrics = undefined;
      work.value.vocal = undefined;
      if (mood.value) moodTab.value = "score";
      Object.assign(exchange, { status: lyricsResult.status,
        body: lyricsResult.lines.join("\n"), openScore: !!mood.value });
    } else if (draft) {
      const track = current.value.id;
      const intent = text.trim() || draft.snapshot?.creativeIntent || "";
      const plan = planMoodScore(draft, intent);
      let result;
      try {
        if (profile) {
          const raw = await request(moodPrompt(draft, intent, instrumentName, false, plan));
          if (isCancelled()) return;
          result = await readWithRetry(raw, reply => parseMoodScore(reply, draft, track, plan),
            () => moodPrompt(draft, intent, instrumentName, true, plan));
        }
      } catch {
        if (isCancelled()) return;
      }
      if (isCancelled()) return;
      const local = !result;
      const { interpretation, ...score } = result ?? composeMoodScore(draft, track, intent, plan);
      const lyricPrompt = work.value.lyricPrompt || work.value.scoreLyrics?.map(cue => cue.text).join("\n") || "";
      checkpoint();
      const composition: Work = {
        ...work.value, ...score, words: [], scoreLyrics: undefined, vocal: undefined, lyricPrompt,
        mood: { ...draft, snapshot: { pop: plan.pop, interpretation, instrument, creativeIntent: intent || undefined,
          scene: draft.scene, timeline: plan.timeline, ...snapshotDrawing(draft) } },
      };
      if (withLyrics) composition.arrangement = arrange(composition);
      if (!activeCurve(draft).length) {
        const phrases = planLyrics(score.notes, score.sections);
        syncPerformanceCurve(composition, phrases.map(slot => slot.notes[0].beat));
      }
      work.value = composition;
      moodTab.value = "score";
      Object.assign(exchange, scoreReply(score.notes.length, interpretation), { openScore: true });
      if (local) exchange.status = "已在本地生成曲谱";
      if (withLyrics) {
        job.value = "正在配词";
        exchange.status = "曲谱已生成，正在配词…";
        const words = await writeLyrics(score.notes, lyricPrompt, composition);
        if (!words || isCancelled()) return;
        work.value.words = words.words;
        Object.assign(exchange, { status: (local ? "已在本地生成曲谱" : "曲谱已生成") + " · " + words.status,
          body: [exchange.body, words.lines.join("\n")].filter(Boolean).join("\n\n") });
      }
    } else {
      const raw = await request(notePrompt({ ...work.value, prompt: text }, span));
      if (isCancelled()) return;
      const notes = parseNotes(raw, work.value, span);
      checkpoint();
      work.value.notes = [
        ...work.value.notes.filter(
          (n) => n.beat >= span.end || n.beat + n.length <= span.start,
        ),
        ...notes,
      ].sort((a, b) => a.beat - b.beat);
      const ids = new Set(work.value.notes.map((n) => n.id));
      work.value.words = work.value.words.filter((w) =>
        w.notes.every((id) => ids.has(id)),
      );
      Object.assign(exchange, scoreReply(notes.length));
    }
    if (lyricAction === "compose" && mood.value?.pop && lyricDraft.split("\n").some(knownLyric))
      exchange.status = "原词已保留 · 部分歌词与参考片段相近";
    if (lyricAction === "compose" || (work.value.words.length && (withLyrics || (lyrics && !staleMood.value))))
      syncPerformanceCurve(work.value);
    if (lyricAction !== "polish" && mood.value?.band) rebuildBand();
    if (lyricAction || lyrics || withLyrics) {
      const source = lyricAction === "polish" ? draftLines(mood.value?.lyricDraft ?? "") : scoreLines(work.value);
      const { candidates } = recommendTitles(source, existingTitles.value);
      const title = initialTitle(work.value.title, candidates);
      if (title !== work.value.title) {
        work.value.title = title;
        exchange.status += " · 已取名《" + title + "》";
      }
    }
    exchange.state = "done";
  } catch (e) {
    if (exchange.state !== "cancelled") {
      exchange.state = "error";
      exchange.status = exchange.openScore ? "曲谱已生成，配词未完成" : "生成失败";
      exchange.body = e instanceof SyntaxError ? "模型回复不完整，请重试。" : message(e);
    }
  } finally {
    cancel = undefined;
    if (exchange.state !== "done") work.value[field] = text;
    conversations.value[taskType].push(exchange);
    pending.value = undefined;
    generationTab.value = undefined;
    job.value = "";
  }
}
async function cancelGeneration() {
  const exchange = pending.value;
  if (!exchange || exchange.state === "done" || exchange.state === "error") return;
  exchange.state = "cancelled";
  exchange.status = "已停止生成";
  try {
    await cancel?.();
  } catch (e) {
    if (pending.value === exchange) {
      exchange.status = "取消失败，请重试。";
    }
  }
}
async function save() {
  if (
    !work.value.title.trim() ||
    !(work.value.bpm >= 30 && work.value.bpm <= 260)
  ) {
    status.value = "请输入作品名称，速度须在 30–260 BPM 内";
    return;
  }
  job.value = "正在保存";
  try {
    await invoke("save_work", { work: work.value });
    saved.value = JSON.stringify(work.value);
    dirty.value = false;
    status.value = "已保存到我的记录";
    emit("saved");
  } catch (e) {
    status.value = message(e);
  } finally {
    job.value = "";
  }
}
function canLeave() {
  return (
    !dirty.value || window.confirm("当前作品有未保存的修改，放弃这些修改？")
  );
}
defineExpose({ canLeave, halt });
onMounted(() => {
  window.addEventListener("keydown", zoomShortcut);
  historyRead = refreshHistory();
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", zoomShortcut);
  halt();
  if (singing.value) void cancelSinging();
  if (pending.value?.state === "working") pending.value.state = "cancelled";
  if (cancel) void cancel();
});
</script>
<template>
  <section ref="studioRoot" class="studio" :class="{ 'mood-workspace': mood }">
    <div class="heading workspace-bar">
      <div class="crumb">工作室 / 创造</div>
      <div class="actions">
        <span v-if="dirty" class="subtle save-state">有未保存的修改</span>
        <button :disabled="!!job || singing" @click="emit('fresh')">
          <svg v-if="mood" class="studio-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3v14M3 10h14" /></svg>新建
        </button>
        <button class="cta" :disabled="!!job || singing" @click="save">
          <svg v-if="mood" class="studio-icon" viewBox="0 0 20 20" aria-hidden="true">
            <path d="M3 3h11l3 3v11H3zM7 3v5h6V3M7 17v-5h6v5" />
          </svg>保存作品
        </button>
      </div>
    </div>
    <div class="studio-layout">
      <section class="panel editor">
        <div class="editor-head">
          <div class="title-tools">
            <svg v-if="mood" class="studio-icon title-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M2 11v2m4-7v12m4-15v18m4-13v8m4-11v14m4-9v4" />
            </svg>
            <input
              class="title-input"
              v-model="work.title"
              aria-label="画布名称"
              placeholder="未命名画布"
              :disabled="!!job"
            />
            <SongTitle :key="work.id" :work="work" :existing="existingTitles" :profile="profile"
              :thinking="thinkingEnabled" :disabled="!!job || singing" :cantonese="!!singerSettings.cantonese"
              @choose="chooseTitle" />
          </div>
          <div v-if="!mood" class="actions" role="group" aria-label="画布工具" title="Ctrl + 加号或减号，或 Ctrl + 滚轮缩放">
            <button
              v-for="m in ['draw', 'move'] as const"
              :key="m"
              :class="{ sel: mode === m }"
              :aria-pressed="mode === m"
              @click="mode = m"
            >
              {{ m === "draw" ? "绘制" : "移动" }}
            </button>

          </div>
        </div>
        <template v-if="mood">
          <div class="mood-tabs inspector-tabs" role="tablist" aria-label="创作工作台"
            @keydown.left.prevent="selectMoodTab" @keydown.right.prevent="selectMoodTab"
            @keydown.home.prevent="selectMoodTab" @keydown.end.prevent="selectMoodTab">
            <button v-for="tab in ['draw', 'score'] as const" :key="tab" type="button" role="tab"
              :id="'mood-tab-' + tab" :aria-controls="'mood-panel-' + tab" :aria-selected="moodTab === tab"
              :tabindex="moodTab === tab ? 0 : -1" @click="moodTab = tab">
              <svg class="studio-icon" viewBox="0 0 20 20" aria-hidden="true">
                <path v-if="tab === 'draw'" d="m3 13 10-10a2 2 0 0 1 3 3L6 16l-4 1zM11 5l3 3M10 17h7" />
                <path v-else d="M7 14V5l10-2v9M7 8l10-2M7 14a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M17 12a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0" />
              </svg>
              {{ tab === "draw" ? "绘制状态" : "律动快照" }}
            </button>
          </div>
          <div id="mood-panel-draw" class="mood-panel" role="tabpanel" aria-labelledby="mood-tab-draw" v-show="moodTab === 'draw'">
            <MoodCanvas :key="work.id" :draft="mood" :work="work" :disabled="!!job || singing" :stale="staleMood"
              :position="scoreTime" :finished="snapshotFinished" @play="playSnapshot" @stop="halt"
              @change="changeDrawing" />
          </div>
          <div id="mood-panel-score" class="mood-panel" role="tabpanel" aria-labelledby="mood-tab-score" v-show="moodTab === 'score'">
            <MoodSnapshot v-model:with-vocal="withVocal" :key="work.id" :work="work" :time="scoreTime" :disabled="!!job"
              :singing="singing" :singing-error="singingError" :singing-status="singingStatus" :finished="snapshotFinished"
              :stale="staleMood"
              :render-progress="vocalProgress" @singing-settings="singingSettings?.open()"
              @play="playSnapshot" @render="renderSinging" @cancel-singing="cancelSinging"
              @stop="halt" @audition="auditionSnapshot" @practice="emit('practice')">
              <template #empty-action>
                <button class="snapshot-back" type="button" @click="moodTab = 'draw'">返回绘制状态</button>
              </template>
            </MoodSnapshot>
          </div>
        </template>
        <template v-else>
        <div class="tracks">
          <div class="track-tab" v-for="(t, index) in work.tracks" :key="t.id">
            <button
              class="track"
              :class="{ sel: t.id === current.id }"
              @click="track = t.id"
              :disabled="!!job"
            >
              <i :style="{ background: t.color }"></i>{{ t.name }}
            </button>
            <button
              v-if="index > 0"
              class="remove-track"
              :aria-label="'删除轨道 ' + t.name"
              :title="'删除 ' + t.name"
              :disabled="!!job"
              @click="removeTrack(t.id)"
            >
              ×
            </button>
          </div>
          <button :disabled="!!job" @click="addTrack">＋ 轨道</button>
        </div>
        <CurveEditor
          ref="editor"
          :work="work"
          :track="current.id"
          :mode="mode"
          :beat="beat"
          :disabled="!!job"
          @stroke="addStroke"
          @move="moveStroke"
          @note="moveNote"
          @audition="listenWord"
        />
        <div class="strip">
          <button :disabled="!history.length || !!job" @click="undo">
            撤销</button
          ><button
            :disabled="!!job || !current.curves.length"
            @click="cleanTrack"
          >
            清除本轨曲线</button
          ><button
            :class="{ sel: solo === current.id }"
            @click="
              halt();
              solo = solo === current.id ? '' : current.id;
            "
          >
            独奏</button
          ><button
            :disabled="!!job"
            :class="{ sel: current.muted }"
            @click="
              checkpoint();
              current.muted = !current.muted;
            "
          >
            静音
          </button>
        </div>
        <div class="lyrics">
          <span>配词</span
          ><button
            v-for="w in work.words"
            :class="{ sel: lit(w.notes) }"
            @click="listenWord(w.notes)"
          >
            {{ w.text }}</button
          ><small v-if="!work.words.length">生成后可逐字试听</small>
        </div>
        <div class="transport">
          <button
            class="play"
            :disabled="!!job || !work.notes.length"
            @click="playing ? halt() : listen()"
          >
            {{ playing ? "■ 停止" : "▶ 试听" }}</button
          ><label
            ><input type="checkbox" v-model="loop" @change="halt" /> 循环</label
          >
          <PlaybackSeek style="flex:1;min-width:155px" :duration="(range.end-range.start)*60/work.bpm"
            :position="Math.max(0,beat-range.start)*60/work.bpm" :disabled="!!job || !work.notes.length" @seek="seekSelection" />
          <label
            >音量
            <input
              aria-label="音量"
              type="range"
              min="0"
              max="1"
              step=".01"
              v-model.number="gain"
              @input="volume(gain)"
          /></label>
        </div>
        </template>
      </section>
      <aside class="panel inspector">
        <div class="inspector-heading">
          <h2>
            <svg v-if="mood" class="studio-icon" viewBox="0 0 20 20" aria-hidden="true">
              <path d="M3 6h3m4 0h7M3 14h7m4 0h3" /><circle cx="8" cy="6" r="2" /><circle cx="12" cy="14" r="2" />
            </svg>创作设置
          </h2>
          <div class="inspector-actions">
            <button v-if="isTauri()" class="history-link" type="button" @click="historyDialog?.open()">对话历史</button>
            <button class="model-link" :disabled="!!job" @click="emit('settings')"
              :title="profile ? profile.name + ' · ' + profile.model : '选择 AI 模型'">
              {{ profile ? profile.model : "选择模型" }} ↗
            </button>
          </div>
        </div>
        <div class="inspector-tabs" role="tablist" aria-label="创作设置"
          @keydown.left.prevent="selectTab" @keydown.right.prevent="selectTab"
          @keydown.home.prevent="selectTab" @keydown.end.prevent="selectTab">
          <button v-for="tab in chatTabs" :key="tab.key" :id="'studio-tab-' + tab.key" role="tab"
            :aria-controls="'studio-panel-' + tab.key" :aria-selected="active === tab.key"
            :tabindex="active === tab.key ? 0 : -1" @click="active = tab.key">
            {{ chatLabel(tab) }}
          </button>
        </div>
        <fieldset v-if="active === 'settings' && mood" class="inspector-parameters mood-settings" role="tabpanel"
          id="studio-panel-settings" aria-labelledby="studio-tab-settings" :disabled="!!job">
          <fieldset class="mood-duration">
            <legend>曲谱时长</legend>
            <div class="duration-fields">
              <label><input type="number" min="0" :max="maxMoodDuration / 60" step="1" aria-label="分钟"
                :value="Math.floor(moodDuration / 60)" @change="changeDuration($event, 60)" /> 分</label>
              <label><input type="number" min="0" max="59" step="1" aria-label="秒"
                :value="moodDuration % 60" @change="changeDuration($event, 1)" /> 秒</label>
            </div>
          </fieldset>
          <div v-if="mood" class="mood-tempo">
            <label>流行风格<select v-model="mood.style" @change="rebuildBand"><option :value="undefined">随描述</option><option value="ballad">律动抒情</option><option value="pop">轻快华语</option><option value="dance">舞曲流行</option></select></label>
            <label>节奏精度<select v-model="mood.gridMode"><option :value="undefined">自动</option><option value="practice">手弹 · 八分</option><option value="production">制作 · 十六分</option></select></label>

            <label for="mood-tempo-slider">节奏倍率 <output for="mood-tempo-slider">{{ tempoRate }}×</output></label>
            <div class="tempo-controls">
              <button type="button" aria-label="降低节奏倍率" :disabled="tempoRate <= 1" @click="changeMoodTempo(tempoRate - 0.05)">−</button>
              <input id="mood-tempo-slider" type="range" min="1" :max="maxMoodTempoMultiplier" step="0.05"
                :value="tempoRate" @input="changeMoodTempo(($event.target as HTMLInputElement).valueAsNumber)" />
              <button type="button" aria-label="提高节奏倍率" :disabled="tempoRate >= maxMoodTempoMultiplier"
                @click="changeMoodTempo(tempoRate + 0.05)">＋</button>
            </div>
            <small>下次生成约 {{ nextBpm }} BPM</small>
          </div>
          <section class="chart-settings">
            <label class="setting-toggle"><input type="checkbox" :checked="!!mood.pop" @change="togglePop">流行参考 · 抖音热歌 Top 50</label>
            <template v-if="mood.pop && popProfile">
              <small>{{ chartDate }} · 速度 {{coverage.bpm.count}} 首 · 中文分句 {{coverage.units.count}} 首 · 重复段 {{coverage.refrain.count}} 首</small>
              <label class="chart-strength">参考强度<input type="range" min="5" max="100" step="5" v-model.number="mood.pop.strength">
                <output>{{mood.pop.strength}}%</output>
              </label>
              <small>主歌约 {{popProfile.units}} 字 · 副歌约 {{popProfile.refrain}} 字 · 音域 {{popProfile.range}} 半音</small>
              <div class="chart-actions">
                <button type="button" @click="mood.pop.seed++">换个动机 · {{mood.pop.seed}}</button>
                <button v-if="mood.band?.mode==='band'" type="button"
                  @click="delete mood.band.sounds?.chords; mood.band.harmony = popProfile.harmony === 'guitar' ? 'guitar' : 'piano'; rebuildBand()">
                  采用{{popProfile.measuredTimbre ? '推荐' : '预设'}}{{popProfile.harmony === 'guitar' ? '吉他' : '钢琴'}}
                </button>
              </div>
            </template>
          </section>
          <BandSettings :work="work" :playing="playing" :disabled="singing" @change="rebuildBand" @sound="playing && halt()" @preview="auditionStyle" />
          <label class="setting-toggle"><input v-model="thinkingEnabled" type="checkbox" /> 思考模式</label>
          <InstrumentPicker :model-value="moodInstrument" :disabled="!!job" :loading="loadingInstrument"
            :error="instrumentError" @update:model-value="chooseMoodInstrument" />
          <button type="button" class="voice-settings-link" :disabled="singing" @click="singingSettings?.open()">演唱设置</button>
        </fieldset>
        <fieldset v-else-if="active === 'settings'" class="inspector-parameters" role="tabpanel"
          id="studio-panel-settings" aria-labelledby="studio-tab-settings" :disabled="!!job">
          <div class="pair">
            <label
              >速度 · BPM<input
                type="number"
                min="30"
                max="260"
                v-model.number="work.bpm"
                @change="
                  work.bpm = clamp(work.bpm || 92, 30, 260);
                  halt();
                " /></label
            ><label
              >调性<select v-model="work.key">
                <option
                  v-for="k in [
                    'C 大调',
                    'D 大调',
                    'F 大调',
                    'G 大调',
                    'A 小调',
                    'D 小调',
                    'E 小调',
                  ]"
                >
                  {{ k }}
                </option>
              </select></label
            >
          </div>
          <label
            >长度 · 小节<input
              type="number"
              step="1"
              :min="minimumBars"
              :value="work.bars"
              @change="changeBars"
          /></label>
          <label class="inline"
            ><input
              type="checkbox"
              v-model="rangeMode"
              @change="halt"
            />指定小节范围</label
          >
          <div class="pair" v-if="rangeMode">
            <label
              >从<input
                type="number"
                min="1"
                :max="work.bars"
                v-model.lazy.number="first"
                @change="
                  first = clamp(Math.floor(first) || 1, 1, work.bars);
                  last = Math.max(first, last);
                  halt();
                "
            /></label>
            <label
              >至<input
                type="number"
                :min="first"
                :max="work.bars"
                v-model.lazy.number="last"
                @change="
                  last = clamp(Math.floor(last) || first, first, work.bars);
                  halt();
                "
            /></label>
          </div>
        </fieldset>
        <div v-else :id="'studio-panel-' + active" role="tabpanel" :aria-labelledby="'studio-tab-' + active" class="studio-chat">
          <StudioConversation :key="work.id + active" class="studio-transcript" :turns="currentConversation"
            :label="active === 'notes' ? '创作对话' : '旋律配词对话'"
            :empty="active === 'notes'
              ? (waveform ? '画出音乐的强弱起伏，再生成曲谱并配词。可以补充场景和故事。' : mood ? '画一条状态曲线，或填写场景、创作描述，即可生成曲谱。' : '绘制曲线后，发送创作描述。')
              : (mood ? '输入配词要求或歌词原文，歌词会随曲谱播放。' : '选择有音符的轨道，再发送配词要求或歌词原文。')"
            :can-open-score="!!mood?.snapshot && !!work.notes.length" @open-score="moodTab = 'score'" />
          <PromptInput v-model="promptDraft" class="studio-composer"
            :key="active" input-id="studio-intent" :label="active === 'notes' ? '创作描述' : '配词要求或歌词原文'"
            :placeholder="active === 'notes' ? '例如：安静一点，结尾留一些空白' : '输入配词要求或歌词原文'"
            :submit-label="submitLabel" :disabled="!!job || singing" :generating="!!generationTab"
            :can-stop="pending?.state === 'working' || pending?.state === 'cancelled'"
            :allow-empty="active === 'notes' || !!melody.length" @submit="generate($event, waveform && active === 'notes')" @stop="cancelGeneration">
            <template v-if="mood" #leading>
              <div v-if="active === 'notes'" class="composer-field">
                <label for="studio-scene">当前场景</label>
                <input id="studio-scene" v-model="mood.scene" placeholder="例如：深夜独处" :disabled="!!job" />
              </div>
              <div v-else class="composer-field">
                <label for="studio-lyric-draft">歌词草稿</label>
                <textarea id="studio-lyric-draft" v-model="mood.lyricDraft" rows="3" maxlength="2400"
                  placeholder="每行一句，空行分段" :disabled="!!job || singing" />
                <div v-if="!job" class="lyric-draft-actions">
                  <button v-if="!mood.lyricDraft?.trim() && (work.words.length || work.scoreLyrics?.length)" type="button"
                    :disabled="singing" @click="mood.lyricDraft = readWorkLyricLines(work).map(line => line.text).join('\n')">载入已配歌词</button>
                  <button type="button" :disabled="singing || !mood.lyricDraft?.trim()"
                    @click="generate(promptDraft, false, 'polish')">完善歌词</button>
                  <button type="button" :disabled="singing || !mood.lyricDraft?.trim()"
                    @click="generate(promptDraft, false, 'compose')">按歌词生成曲谱</button>
                </div>
              </div>
            </template>
            <template v-if="mood && active === 'notes'" #footer>
              <span class="composer-duration">{{ clockLabel(moodDuration) }}</span>
              <button v-if="!job" type="button" class="composer-with-lyrics" :disabled="singing"
                @click="generate(promptDraft, !waveform)">{{ waveform ? "只生成曲谱" : "生成曲谱并配词" }}</button>
            </template>
            <template #feedback>
              <p v-if="status" class="status composer-status" role="status">{{ status }}</p>
            </template>
          </PromptInput>
        </div>
        <p v-if="active === 'settings' && status" class="status" role="status">{{ status }}</p>
      </aside>
    </div>
    <StudioHistory ref="historyDialog" />
    <SingingSettings ref="singingSettings" v-model="singerSettings" :work="work" :duration="mood?.snapshot ? seconds(work) : moodDuration" />
  </section>
</template>

<style scoped>
.mood-workspace {
  --panel: #11172a;
  --line: #29354e;
  --ink: #edf4ff;
  --muted: #99acca;
  --mint: #57f1dc;
}
.mood-workspace .panel { background:var(--panel); border-color:var(--line); }
.mood-workspace .editor-head, .mood-workspace .inspector-heading {
  background:linear-gradient(108deg,#161f36,#11172a 70%);
  padding:9px 16px;
  min-height:50px;
}
.mood-workspace .inspector-heading { border-bottom:1px solid var(--line); }
.mood-workspace .title-input { font-size:19px; border-radius:4px; }
.mood-workspace .studio-icon {
  display:inline-block; width:16px; height:16px; margin-right:6px; vertical-align:-3px;
  stroke:currentColor; stroke-linecap:round; stroke-linejoin:round; stroke-width:1.65; fill:none;
}
.mood-workspace .title-icon { flex:none; width:23px; height:23px; margin-right:0; color:var(--mint); stroke-width:2.2; }
.mood-workspace .inspector-heading .studio-icon { color:#b8adff; width:18px; height:18px; }
.mood-workspace .inspector-heading .model-link {
  border:1px solid #514875; background:#272442; border-radius:7px;
  padding:4px 8px; color:#c9baff; font-size:12px;
}
.mood-workspace .inspector-heading .model-link:enabled:hover { background:#342e5e; color:#edf4ff; }
.mood-workspace .inspector-tabs button { min-height:39px; }
.mood-workspace .inspector-tabs button[aria-selected=true] {
  background:linear-gradient(transparent, #57f1dc0f); color:var(--mint); border-bottom-color:var(--mint);
}
.mood-workspace .inspector .inspector-tabs button[aria-selected=true] {
  background:linear-gradient(transparent, #9a86ff16); color:#c4b8ff; border-bottom-color:#9a86ff;
}
.mood-workspace .inspector-tabs button:hover { color:var(--ink); background-color:#99acca0c; }
.mood-workspace .studio-chat, .mood-workspace .studio-transcript { background:#0c1121; }
.mood-workspace .studio-transcript :deep(.conversation-empty) {
  position:relative; color:#bdcce5; padding:12px 14px 12px 41px;
  border:1px solid #2c3654; border-radius:4px 14px 14px 14px;
  background:linear-gradient(120deg,#211f40,#151e34);
}
.mood-workspace .studio-transcript :deep(.conversation-empty)::before {
  content:""; position:absolute; top:15px; left:12px; height:17px; width:18px;
  background:linear-gradient(105deg,#57f1dc,#9a86ff 62%,#fc79be);
  mask:linear-gradient(#000 0 0) 0 50% / 2px 4px, linear-gradient(#000 0 0) 25% 50% / 2px 12px,
       linear-gradient(#000 0 0) 50% 50% / 2px 17px, linear-gradient(#000 0 0) 75% 50% / 2px 10px,
       linear-gradient(#000 0 0) 100% 50% / 2px 5px;
  mask-repeat:no-repeat;
}
.mood-workspace .studio-composer :deep(.prompt-input-group),
.mood-workspace .composer-field input, .mood-workspace .composer-field textarea {
  background:#090e1d; border-color:#303d59; color:var(--ink);
}
.mood-workspace .studio-composer :deep(.prompt-input-group:focus-within),
.mood-workspace .composer-field :is(input,textarea):focus-visible {
  border-color:#8e80e3; box-shadow:0 0 0 3px #9a86ff19;
}
.mood-workspace .studio-composer :deep(.prompt-input-textarea) { background:transparent; }
.mood-workspace .studio-composer :deep(::placeholder) { color:#8497b8; }
.mood-workspace .composer-duration { color:#afbed9; font-family:"Cascadia Mono",Consolas,monospace; }
.mood-workspace .composer-with-lyrics { background:#272442; color:#cec4ff; border-color:#514875; }
.mood-workspace .composer-with-lyrics:hover:enabled { border-color:#9a86ff; color:var(--ink); }
.mood-workspace .snapshot-back { color:var(--mint); background:#15313a; border-color:#29575e; }
@media (max-width: 960px) {
  .mood-workspace .inspector-heading { padding-inline:10px; gap:6px; }
  .mood-workspace .inspector-heading .studio-icon { display:none; }
}
@media (max-width: 540px) {
  .mood-workspace .workspace-bar .crumb { display:none; }
  .mood-workspace .workspace-bar .actions { width:100%; gap:6px; }
  .mood-workspace .workspace-bar .save-state { margin-right:auto; font-size:12px; }
  .mood-workspace .workspace-bar .studio-icon { display:none; }
}
.chart-settings { display:grid; gap:9px; }
.chart-settings .setting-toggle { display:flex; align-items:center; margin:0; }
.chart-settings .chart-strength,.chart-actions { display:flex; align-items:center; gap:8px; margin:0; }
.chart-actions button { padding:5px 8px; font-size:12px; }
.chart-strength input { flex:1; padding:0; }
.chart-strength output { color:var(--mint); }
.mood-tabs { padding-inline: 14px; }
.mood-tabs button { flex: none; padding-inline: 14px; }
.mood-settings { display: grid; align-content: start; gap: 17px; min-width: 0; }
.mood-duration { min-width: 0; padding: 0; border: 0; margin: 0; }
.mood-tempo { display: grid; gap: 6px; font-size: 13px; }
.mood-tempo label { display: flex; justify-content: space-between; }
.mood-tempo output { color: var(--mint); font-variant-numeric: tabular-nums; }
.tempo-controls { display: grid; grid-template-columns: 32px minmax(0, 1fr) 32px; align-items: center; gap: 8px; }
.tempo-controls button { padding: 3px; min-height: 30px; }
.tempo-controls input { width: 100%; padding: 0; margin: 0; }
.mood-duration legend, .composer-field label { color: var(--ink); padding: 0; font-size: 13px; }
.duration-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.duration-fields label { display: flex; flex-direction: row; align-items: center; gap: 7px; white-space: nowrap; }
.duration-fields input { width: 100%; min-width: 0; }
.composer-field { display: grid; gap: 5px; }
.composer-field label { margin: 0; }
.composer-field input { width: 100%; min-width: 0; font-size: 13px; }
.composer-field textarea { width: 100%; min-height: 62px; max-height: 140px; font-size: 13px; }
.lyric-draft-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.lyric-draft-actions button { padding: 5px 7px; font-size: 12px; }
.composer-duration { margin-right: auto; align-self: center; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
.composer-with-lyrics { padding: 5px 8px; font-size: 12px; white-space: nowrap; }
.studio-composer :deep(.prompt-input-footer) { flex-wrap: wrap; }
@media (min-width: 761px) and (max-width: 1050px) {
  .studio-composer :deep(.prompt-input-footer) { gap: 4px; }
  .studio-composer :deep(.prompt-input-action), .composer-with-lyrics { padding-inline: 5px; }
}
.composer-status.status { margin: 0; color: var(--ink); }
.setting-toggle { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 13px; }
.setting-toggle input { width: auto; accent-color: var(--mint); }
.voice-settings-link { justify-self: start; }
</style>
