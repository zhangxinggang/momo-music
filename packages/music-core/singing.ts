import { pinyin } from "pinyin-pro";
import { lyricUnits, LyricResponseError, seconds, type Note, type Work } from "@momo/music-core";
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
  lastOnset?: number;
  track?: string;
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

export function singingSegments(work: Pick<Work, "bpm" | "bars" | "notes" | "words" | "mood">): SingingSegment[] {
  const beatMs = 60_000 / work.bpm;
  const scoreEnd = Math.floor(seconds(work) * 1000 / frameMs + 1e-7) * frameMs;
  const noteById = new Map(work.notes.map(note => [note.id, note]));
  const generated = !!work.mood?.snapshot;
  const heldGap = generated ? Math.min(1000, 1.8 * beatMs) : 220;
  const bound = new Set(work.words.filter(w => w.text.trim()).flatMap(w => w.notes));
  const unsungByTrack = new Map<string, number[]>();
  for (const n of work.notes) if (!bound.has(n.id)) {
    const times = unsungByTrack.get(n.track) ?? [];
    times.push(onFrame(n.beat * beatMs));
    unsungByTrack.set(n.track, times);
  }
  for (const times of unsungByTrack.values()) times.sort((a,b) => a-b);
  function nextInstrumental(track: string, start: number) {
    const times = unsungByTrack.get(track) ?? [];
    let low = 0, high = times.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (times[mid] <= start) low = mid + 1; else high = mid;
    }
    return times[low] ?? Infinity;
  }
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
    const breaks = lyricUnits(word.text).filter(u => /\p{Script=Han}/u.test(u))
      .map(u => /[\n，。！？；、：,.!?;:…]/u.test(u));
    return [{ notes, lyrics: [...lyrics], breaks, phraseEnd: word.text.includes("\n") }];
  }).sort((a, b) => a.notes[0].beat - b.notes[0].beat);

  const phones = mandarinPhones(groups.map(group => group.lyrics.join("") + (group.phraseEnd ? "\n" : "")).join(""));

  let offset = 0;
  const raw = groups.flatMap(({ notes, lyrics, breaks }, groupIndex) => {
    const units = lyrics.map((text, index) => ({
      text, phoneme: phones[offset + index], phraseEnd: breaks[index],
    }));
    offset += units.length;
    const nextGroup = groups[groupIndex + 1]?.notes[0].beat ?? Infinity;
    const phrase = notes.flatMap((note, i): Event[] => {
      const start = onFrame(note.beat * beatMs);
      const limit = Math.min(scoreEnd, onFrame(Math.min(notes[i + 1]?.beat ?? Infinity, nextGroup) * beatMs));
      const gate = note.instrumentGate;
      const written = gate && gate > 0 && gate < 1 ? note.length / gate : note.length;
      const playedEnd = onFrame((note.beat + note.length) * beatMs);
      const originalEnd = Math.max(playedEnd,
        Math.min(nextInstrumental(note.track, start), onFrame((note.beat + written) * beatMs)));
      const first = Math.floor(i * units.length / notes.length);
      if (units.length <= notes.length) {
        const previous = Math.floor((i - 1) * units.length / notes.length);
        const priorNote = notes[i - 1];
        const continued = first === previous && note.track === priorNote.track &&
          nextInstrumental(note.track, onFrame(priorNote.beat * beatMs)) >= start &&
          onFrame((note.beat - priorNote.beat - priorNote.length / (priorNote.instrumentGate || 1)) * beatMs) <= heldGap;
        const minimum = (continued ? 2 : 3) * frameMs;
        const end = Math.min(limit, Math.max(originalEnd, start + minimum));
        if (end - start < minimum)
          throw Error("有音符太短，无法清晰演唱。请延长音符或减少歌词。");
        const lastOfUnit = i + 1 === notes.length || Math.floor((i + 1) * units.length / notes.length) !== first;
        return [{ ...units[first], track: note.track, phraseEnd: lastOfUnit && breaks[first],
          start, end, pitch: note.pitch, type: continued ? 3 : 2 }];
      }
      const assigned = units.slice(first, Math.floor((i + 1) * units.length / notes.length));
      const minimum = assigned.length * 3 * frameMs;
      const end = Math.min(limit, Math.max(originalEnd, start + minimum));
      if (end - start < minimum) throw Error("歌词超出了音符可用的演唱时长。");
      return assigned.map((unit, index) => ({
        ...unit,
        start: start + onFrame(index * (end - start) / assigned.length),
        end: start + onFrame((index + 1) * (end - start) / assigned.length),
        pitch: note.pitch, track: note.track,
        type: 2,
      }));
    });
    return phrase;
  });

  // Merge the release gaps between syllables of one line into a connected vocal
  // phrase. The next syllable still starts on its original score onset.
  const events: Event[] = [];
  for (const next of raw) {
    const previous = events.at(-1);
    if (!previous) { events.push(next); continue; }
    const gap = next.start - previous.end;
    if (!previous.phraseEnd && previous.track === next.track && gap > 0 && gap <= heldGap &&
        nextInstrumental(previous.track!, previous.lastOnset ?? previous.start) >= next.start) previous.end = next.start;
    // Repeating the same conditioning token can re-articulate a held vowel.
    // Separate lyric units always get their own onset, even for identical words.
    if (next.type === 3 && previous.pitch === next.pitch && previous.end === next.start) {
      previous.end = next.end;
      previous.phraseEnd = next.phraseEnd;
      previous.lastOnset = next.start;
    } else events.push(next);
  }

  const segments: SingingSegment[] = [];
  let start = 0;
  let previousEnd = 0;
  for (let i = 0; i < events.length; i++) {
    const current = events[i];
    const next = events[i + 1];
    const gap = next ? next.start - current.end : Infinity;
    // Keep two short lines in one take so the singer can carry tone and energy
    // through the notated breath. Long instrumental gaps still split below.
    const breath = current.phraseEnd && gap >= 200 && current.end - events[start].start >= 6500;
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
