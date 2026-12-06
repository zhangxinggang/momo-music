import { pinyin } from "pinyin-pro";
import { LyricResponseError, seconds, type Note, type Work } from "@momo/music-core";
import { mandarinTones } from "#soulx-tones";

export type SingingSegment = {
  index: string;
  language: "Mandarin";
  time: [number, number];
  text: string;
  phoneme: string;
  duration: string;
  note_pitch: string;
  note_type: string;
};

type Event = {
  start: number;
  end: number;
  pitch: number;
  text: string;
  phoneme: string;
  type: 1 | 2 | 3; // Rest, syllable onset, or another note on the same syllable.
  phraseEnd?: boolean;
};

const silence = (start: number, end: number): Event =>
  ({ start, end, pitch: 0, text: "<SP>", phoneme: "<SP>", type: 1 });
const frameMs = 20;
const onFrame = (milliseconds: number) => Math.round(milliseconds / frameMs) * frameMs;

export function mandarinPhones(text: string) {
  const lyrics = [...text.replace(/[\s\p{P}]/gu, "")];
  const syllables = pinyin(text, { type: "array", toneType: "num", nonZh: "removed" });
  if (syllables.length !== lyrics.length) throw new LyricResponseError("歌词中有无法转换为普通话拼音的字。");
  return syllables.map((value, index) => {
    const match = /^([a-z:]+)([0-5])?$/u.exec(value.replace(/[üv]/gu, "u:").replaceAll("ê", "e"));
    const spelling = match?.[1] ?? "";
    const tones = mandarinTones.get(spelling);
    if (!tones) throw new LyricResponseError(`当前歌手无法发出「${lyrics[index]}」的读音，请换用常见的汉字。`);
    const tone = match?.[2] && match[2] !== "0" ? match[2] : "5";
    return "zh_" + spelling + (tones.includes(tone) ? tone : tones[0]);
  });
}

export function singingSegments(work: Pick<Work, "bpm" | "bars" | "notes" | "words">): SingingSegment[] {
  const beatMs = 60_000 / work.bpm;
  const scoreEnd = Math.floor(seconds(work) * 1000 / frameMs + 1e-7) * frameMs;
  const noteById = new Map(work.notes.map(note => [note.id, note]));
  const groups = work.words.flatMap(word => {
    const onsets = new Map<number, Note>();
    for (const id of word.notes) {
      const note = noteById.get(id);
      if (note && note.length > 0 && note.beat >= 0 && note.beat * beatMs < scoreEnd &&
          note.pitch > (onsets.get(note.beat)?.pitch ?? 0)) onsets.set(note.beat, note);
    }
    const notes = [...onsets.values()].sort((a, b) => a.beat - b.beat);
    const lyrics = word.text.replace(/[\s\p{P}]/gu, "");
    if (!notes.length || !lyrics) return [];
    if (/[^\p{Script=Han}]/u.test(lyrics)) throw Error("当前歌手支持普通话歌词。请使用汉字配词。");
    return [{ notes, lyrics: [...lyrics], phraseEnd: word.text.includes("\n") }];
  }).sort((a, b) => a.notes[0].beat - b.notes[0].beat);

  const phones = mandarinPhones(groups.map(group => group.lyrics.join("") + (group.phraseEnd ? "\n" : "")).join(""));

  let offset = 0;
  const events = groups.flatMap(({ notes, lyrics, phraseEnd }, groupIndex) => {
    const units = lyrics.map((text, index) => ({
      text, phoneme: phones[offset + index],
    }));
    offset += units.length;
    const nextGroup = groups[groupIndex + 1]?.notes[0].beat ?? Infinity;
    const phrase = notes.flatMap((note, i): Event[] => {
      const start = onFrame(note.beat * beatMs);
      const limit = Math.min(scoreEnd, onFrame(Math.min(notes[i + 1]?.beat ?? Infinity, nextGroup) * beatMs));
      const originalEnd = onFrame((note.beat + note.length) * beatMs);
      const first = Math.floor(i * units.length / notes.length);
      if (units.length <= notes.length) {
        const previous = Math.floor((i - 1) * units.length / notes.length);
        const priorNote = notes[i - 1];
        const continued = first === previous && (note.beat - priorNote.beat - priorNote.length) * beatMs <= 80;
        const minimum = (continued ? 2 : 3) * frameMs;
        const end = Math.min(limit, Math.max(originalEnd, start + minimum));
        if (end - start < minimum)
          throw Error("有音符太短，无法清晰演唱。请延长音符或减少歌词。");
        return [{ ...units[first], start, end, pitch: note.pitch, type: continued ? 3 : 2 }];
      }
      const assigned = units.slice(first, Math.floor((i + 1) * units.length / notes.length));
      const minimum = assigned.length * 3 * frameMs;
      const end = Math.min(limit, Math.max(originalEnd, start + minimum));
      if (end - start < minimum) throw Error("歌词超出了音符可用的演唱时长。");
      return assigned.map((unit, index) => ({
        ...unit,
        start: start + onFrame(index * (end - start) / assigned.length),
        end: start + onFrame((index + 1) * (end - start) / assigned.length),
        pitch: note.pitch,
        type: 2,
      }));
    });
    if (phrase.length) phrase.at(-1)!.phraseEnd = phraseEnd;
    return phrase;
  });

  const segments: SingingSegment[] = [];
  let start = 0;
  let previousEnd = 0;
  for (let i = 0; i < events.length; i++) {
    const current = events[i];
    const next = events[i + 1];
    const gap = next ? next.start - current.end : Infinity;
    const breath = current.phraseEnd && gap >= 200 && current.end - events[start].start >= 3200;
    if (next && !breath && gap < 650 &&
        (next.end - events[start].start <= 12_000 || next.type === 3)) continue;
    const line = events.slice(start, i + 1);
    if (line[0].type === 3) line[0] = { ...line[0], type: 2 };
    const segmentStart = Math.max(previousEnd, line[0].start - 120);
    const segmentEnd = Math.min(scoreEnd, current.end + 120, current.end + Math.floor(gap / 2 / frameMs) * frameMs);
    const withRests = line.flatMap((event, index) => {
      const previous = line[index - 1]?.end ?? segmentStart;
      return event.start > previous ? [silence(previous, event.start), event] : [event];
    });
    if (segmentEnd > current.end) withRests.push(silence(current.end, segmentEnd));
    segments.push({
      index: `momo_${segments.length + 1}`, language: "Mandarin", time: [segmentStart, segmentEnd],
      text: withRests.map(event => event.text).join(" "),
      phoneme: withRests.map(event => event.phoneme).join(" "),
      duration: withRests.map(event => ((event.end - event.start) / 1000).toFixed(3)).join(" "),
      note_pitch: withRests.map(event => event.pitch).join(" "),
      note_type: withRests.map(event => event.type).join(" "),
    });
    start = i + 1;
    previousEnd = segmentEnd;
  }
  if (!segments.length) throw Error("请先为曲谱配词。");
  return segments;
}
