import { lyricCraft, lyricForm, writingGuides } from "#lyric-craft";
import type { PopSettings, PopProfile } from "./pop";
import type { Arrangement, Band } from "./arrangement";

export type Point = { beat: number; pitch: number };
export type Stroke = { id: string; points: Point[] };
export type Track = {
  id: string;
  name: string;
  color: string;
  muted: boolean;
  curves: Stroke[];
};
export type Note = Point & {
  id: string;
  track: string;
  length: number;
  /** Fraction of the written duration actually played by an articulated instrument. */
  instrumentGate?: number;
  velocity: number;
};
export type Word = { text: string; notes: string[] };
export type LyricCue = { at: number; text: string };
export type SectionRole = "intro" | "verse" | "chorus" | "bridge" | "outro";
export type ScoreSection = { role: SectionRole; start: number; end: number };
export type MoodPoint = { x: number; y: number };
export type MoodCategory = { id: string; name: string };
export type MoodBand = { categoryId: string; low: number; high: number };
export type MoodInterval = {
  start: number; end: number; category?: string;
  from: number; to: number; low: number; high: number;
};
export type MoodDraft = {
  /** Missing on existing works. The two editors keep independent normalized points. */
  drawMode?: "state" | "waveform";
  curve: MoodPoint[];
  waveform?: MoodPoint[];
  scene: string;
  lyricDraft?: string;
  durationSeconds: number;
  tempoMultiplier?: number;
  style?: 'ballad' | 'pop' | 'dance';
  gridMode?: 'practice' | 'production';
  pop?: PopSettings;
  band?: Band;
  rhythmSection?: boolean;
  instrument: string;
  categories?: MoodCategory[];
  bands?: MoodBand[];
  snapshot?: {
    /** Envelope used by this score, even if the drawing has since changed. */
    waveform?: MoodPoint[];
    pop?: PopProfile;
    interpretation: string; instrument: string; creativeIntent?: string;
    scene?: string; timeline?: MoodInterval[]; inputSignature?: string; lyricSource?: string; autoCurve?: boolean;
  };
};
export interface Work {
  version: 1;
  id: string;
  title: string;
  bpm: number;
  bars: number;
  key: string;
  tracks: Track[];
  notes: Note[];
  words: Word[];
  prompt: string;
  lyricPrompt: string;
  updated?: number;
  midi?: { lyrics: LyricCue[] };
  lyricText?: string;
  previousLyricWords?: Word[];
  scoreLyrics?: LyricCue[];
  sections?: ScoreSection[];
  mood?: MoodDraft;
  arrangement?: Arrangement;
  vocal?: VocalTrack;
}
export type VocalTrack = { id: string; voiceName: string; durationMs: number; bandTrimDb?: number; masterId?: string };
export const colors = ["#72e4de", "#f9b774", "#b698ff", "#ef93b1", "#99cbea"];
export const uid = () => crypto.randomUUID();
export const clamp = (v: number, low: number, high: number) =>
  Math.min(high, Math.max(low, v));
export function makeTrack(index: number): Track {
  return {
    id: uid(),
    name: index === 0 ? "主旋律" : index === 1 ? "伴奏" : "声部 " + (index + 1),
    color: colors[index % colors.length],
    muted: false,
    curves: [],
  };
}
export function newWork(): Work {
  return {
    version: 1,
    id: uid(),
    title: "未命名画布",
    bpm: 92,
    bars: 4,
    key: "C 大调",
    tracks: [makeTrack(0)],
    notes: [],
    words: [],
    prompt: "",
    lyricPrompt: "",
  };
}
export const noteName = (pitch: number) =>
  ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"][
    pitch % 12
  ] +
  (Math.floor(pitch / 12) - 1);
export const totalBeats = (w: Pick<Work, "bars">) => w.bars * 4;
export const seconds = (w: Pick<Work, "bars" | "bpm">) => (totalBeats(w) * 60) / w.bpm;
export function pitchOf(name: string) {
  const m = /^([A-G])([#b]?)(-?\d+)$/.exec(name);
  return m
    ? (Number(m[3]) + 1) * 12 +
        "C D EF G A B".indexOf(m[1]) +
        (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0)
    : NaN;
}
export function parseModelResult(raw: string, key: "notes" | "words" | "sections" | "lines" | "phrases" | "titles") {
  function candidate(text: string) {
    try {
      const result = JSON.parse(text);
      return Array.isArray(result?.[key]) ? result : undefined;
    } catch {
      return undefined;
    }
  }
  const direct = candidate(raw.trim());
  if (direct) return direct;
  for (const match of raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const fenced = candidate(match[1]);
    if (fenced) return fenced;
  }
  // Accept complete objects embedded in prose, regardless of key order.
  for (const match of raw.matchAll(/\{\s*"/g)) {
    const start = match.index;
    let depth = 0, quoted = false, escaped = false;
    for (let i = start; i < raw.length; i++) {
      const char = raw[i];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === "{") depth++;
      else if (char === "}" && --depth === 0) {
        const result = candidate(raw.slice(start, i + 1));
        if (result) return result;
        break;
      }
    }
  }
  throw new SyntaxError("模型回复中没有完整的 JSON 结果");
}
export type Span = { start: number; end: number };
export function notePrompt(w: Work, range: Span) {
  const tracks = w.tracks
    .map((t) => ({
      id: t.id,
      role: t.name,
      curves: t.curves.flatMap((c) => {
        const points = c.points;
        if (
          !points.length ||
          points[0].beat >= range.end ||
          points.at(-1)!.beat < range.start
        )
          return [];
        // Preserve each segment and its extrema, including the endpoints of short strokes.
        const sample: Point[] = [];
        for (let i = 0; i < points.length; ) {
          const group = [points[i++]];
          while (i < points.length && points[i].beat - group[0].beat < 0.25)
            group.push(points[i++]);
          const pitches = group.map((p) => p.pitch);
          const indices = new Set([
            0,
            pitches.indexOf(Math.min(...pitches)),
            pitches.indexOf(Math.max(...pitches)),
            group.length - 1,
          ]);
          for (const j of [...indices].sort((a, b) => a - b))
            sample.push(group[j]);
        }
        return [sample.map((p) => [+p.beat.toFixed(2), +p.pitch.toFixed(1)])];
      }),
    }))
    .filter((t) => t.curves.length);
  return (
    '依据每轨曲线的起伏、峰谷、停顿、调性与创作意图编曲。每条曲线为一段连续乐句，点为[绝对拍位,MIDI音高]，线段之间留白。只生成范围内音符，拍位以0开始，结束不能越界。返回 JSON {"notes":[{"track":"轨道id","beat":0,"pitch":60,"length":1,"velocity":0.8}]}。力度0至1，音高36至96。\n' +
    JSON.stringify({
      tempo: w.bpm,
      key: w.key,
      range,
      tracks,
      intent: w.prompt,
    })
  );
}
export function parseNotes(raw: string, w: Work, range: Span): Note[] {
  const rows = parseModelResult(raw, "notes").notes;
  if (!Array.isArray(rows) || !rows.length || rows.length > 4096)
    throw Error("模型未返回有效音符，请重试");
  return rows
    .map((n) => {
      if (
        !n ||
        !w.tracks.some((t) => t.id === n.track && t.curves.length) ||
        !Number.isInteger(n.pitch) ||
        n.pitch < 36 ||
        n.pitch > 96 ||
        !Number.isFinite(n.beat) ||
        n.beat < range.start ||
        !Number.isFinite(n.length) ||
        n.length <= 0 ||
        n.beat + n.length > range.end + 0.00001 ||
        !Number.isFinite(n.velocity) ||
        n.velocity <= 0 ||
        n.velocity > 1
      )
        throw Error("模型返回的音符超出轨道、拍位或音域，请重试");
      return {
        id: uid(),
        track: n.track,
        pitch: n.pitch,
        beat: n.beat,
        length: n.length,
        velocity: n.velocity,
      };
    })
    .sort((a, b) => a.beat - b.beat);
}
function melodyOnsets(notes: Note[]) {
  const onsets = new Map<number, Note>();
  for (const note of notes) {
    const previous = onsets.get(note.beat);
    if (!previous || note.pitch > previous.pitch) onsets.set(note.beat, note);
  }
  return [...onsets.values()].sort((a, b) => a.beat - b.beat);
}

type LyricContext = { bpm: number; key: string; scene?: string; interpretation?: string };

export function wordPrompt(notes: Note[], intent: string, context: LyricContext, retry = false) {
  const onsets = melodyOnsets(notes);
  const sampleCount = Math.min(24, onsets.length);
  const examples = Array.from({ length: sampleCount }, (_, i) => {
    const index = sampleCount === 1 ? 0 : Math.round(i * (onsets.length - 1) / (sampleCount - 1));
    const { beat, pitch, length } = onsets[index];
    return [Number(beat.toFixed(2)), pitch, Number(length.toFixed(2))];
  });
  const targetLines = clamp(Math.round(onsets.length / (retry ? 14 : 10)), 1, retry ? 12 : 18);
  return (retry ? "上次歌词输出不完整。从头写出完整歌词并闭合 JSON 对象。\n" : "") +
    `根据 craft、场景、旋律和用户要求写歌词。若用户提供歌词原文，保持原文及段落顺序；否则写约 ${targetLines} 行简短、可唱的原创歌词，起伏明显处可复现副歌句。melody 仅为整首旋律的采样，每项是 [拍位, MIDI 音高, 时值]。应用会根据完整旋律给歌词对齐时间。只返回一个形如 {"lines":["第一行歌词","第二行歌词"]} 的完整 JSON 对象。lines 逐行存放纯文本，省略音符引用、时间戳、段落标签和说明。\n` +
    JSON.stringify({ intent, ...context, craft: lyricCraft, guides: writingGuides(intent, retry), formGuide: lyricForm([intent,context.scene,context.interpretation].join(" ")), onsetCount: onsets.length, melody: examples, ...(retry ? { retry: true } : {}) });
}

export class LyricResponseError extends Error {}

export function parseLyricLines(raw: string): string[] {
  const { lines } = parseModelResult(raw, "lines");
  const values = lines.map((line: unknown) => typeof line === "string" ? line : (line as { text?: unknown } | null)?.text);
  if (!values.every((line: unknown) => typeof line === "string"))
    throw new LyricResponseError("模型返回的歌词行格式无效。");
  const text = values.flatMap((line: string) => line.split(/\r?\n/)).map((line: string) => line.trim()).filter(Boolean);
  if (!text.length) throw new LyricResponseError("模型没有返回歌词。");
  return text;
}

export function lyricUnits(line: string) {
  const units: string[] = [];
  let opening = "";
  const tokens = line.match(/[\p{Script=Latin}\p{Number}]+(?:['’][\p{Script=Latin}\p{Number}]+)*|\s+|./gu) ?? [];
  for (const token of tokens) {
    if (/^[\s\p{P}\p{M}]+$/u.test(token)) {
      if (units.length) units[units.length - 1] += token;
      else opening += token;
    } else {
      units.push(opening + token);
      opening = "";
    }
  }
  if (opening.trim()) units.push(opening);
  return units;
}

export function alignLyricLines(lines: string[], notes: Note[]): Word[] {
  const onsets = melodyOnsets(notes);
  const syllables = lines.flatMap((line, index) => {
    const units = lyricUnits(line);
    if (units.length && index < lines.length - 1) units[units.length - 1] += "\n";
    return units;
  });
  const count = Math.min(onsets.length, syllables.length);
  return Array.from({ length: count }, (_, index) => ({
    text: syllables.slice(Math.floor(index * syllables.length / count),
      Math.floor((index + 1) * syllables.length / count)).join(""),
    notes: onsets.slice(Math.floor(index * onsets.length / count),
      Math.floor((index + 1) * onsets.length / count)).map(note => note.id),
  }));
}

export function parseWords(raw: string, notes: Note[]): Word[] {
  const words = parseModelResult(raw, "words").words;
  if (!Array.isArray(words) || !words.length) throw Error("配词结果为空");
  const order = new Map(notes.map((n, i) => [n.id, i]));
  let last = -1;
  return words.map((w) => {
    if (
      !w ||
      typeof w.text !== "string" ||
      !w.text.trim() ||
      !Array.isArray(w.notes) ||
      !w.notes.length
    )
      throw Error("配词格式无效");
    for (const id of w.notes) {
      const i = order.get(id);
      if (i === undefined || i <= last)
        throw Error("配词引用了无效或乱序的音符");
      last = i;
    }
    return { text: w.text, notes: w.notes };
  });
}
