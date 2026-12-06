import { pianoKeys } from "@momo/audio-engine";
import { noteName, type LyricCue, type Work } from "@momo/music-core";
import type { Sound } from "./scores";

const keys = new Map(pianoKeys.map((key) => [key.code, key]));
const pitches = new Map(pianoKeys.map((key) => [key.pitch, key]));
type PianoKey = (typeof pianoKeys)[number];
type Entry = {
  label: string;
  keys: PianoKey[];
  gap: number;
  at: number;
  notes: Sound[];
};

export function readManualScore(source: string): Entry[] {
  const entries: Entry[] = [];
  // Legacy scores spell chords with either kind of bracket and use ^ for Shift.
  const tokens =
    source.match(
      /<\/?br\s*\/?>|\s+|\[[^\]]*\]|\([^)]*\)|\^[A-Z0-9]|[\u3400-\u9fff]+|./gi,
    ) ?? [];
  let gap = 0;
  let at = 0;
  for (const token of tokens) {
    if (token.startsWith("<") || /^\s+$/.test(token)) {
      gap = Math.max(gap, token.startsWith("<") ? 24 : 7);
      continue;
    }
    const letters = token.replace(/[()[\]\s]/g, "");
    const chord: PianoKey[] = [];
    for (const match of letters.toUpperCase().matchAll(/(\^?)([A-Z0-9])/g)) {
      const code = (match[1] ? "b" : "") + match[2].charCodeAt(0);
      const key = keys.get(code);
      if (key) chord.push(key);
    }
    entries.push({
      keys: chord,
      gap,
      at,
      notes: chord.map((k) => ({
        pitch: k.pitch,
        beat: at,
        length: 0.42,
        velocity: 0.8,
      })),
      label: chord.length
        ? chord.map((k) => k.label.replace("⇧+", "⇧")).join("+")
        : token,
    });
    if (chord.length) at += 0.5;
    gap = 0;
  }
  return entries;
}

export function readWorkLyrics(work: Work): LyricCue[] {
  if (work.scoreLyrics) return work.scoreLyrics;
  if (work.midi) return work.midi.lyrics;
  const audible = new Set(work.tracks.filter(t => !t.muted).map(t => t.id));
  const beats = new Map(work.notes.filter(n => audible.has(n.track)).map(n => [n.id, n.beat]));
  return (work.words ?? []).flatMap(word => {
    const start = Math.min(...word.notes.map(id => beats.get(id) ?? Infinity));
    return Number.isFinite(start) ? [{ text: word.text, at: start * 60 / work.bpm }] : [];
  }).sort((a, b) => a.at - b.at);
}

export function lyricSpace(before: string, after: string) {
  return /[\p{Script=Latin}\p{Number},.!?:;]$/u.test(before) &&
    /^[\p{Script=Latin}\p{Number}]/u.test(after) ? " " : "";
}

export function readWorkLyricLines(work: Work): LyricCue[] {
  const cues = readWorkLyrics(work);
  if (work.scoreLyrics || work.midi) return cues;
  const lines: LyricCue[] = [];
  let line: LyricCue | undefined;
  for (const cue of cues) {
    const parts = cue.text.split(/\r?\n/u);
    for (const [index, text] of parts.entries()) {
      if (text) {
        line ??= { at: cue.at, text: "" };
        line.text += lyricSpace(line.text, text) + text;
      }
      if (line && (index < parts.length - 1 || /[。！？!?]$/u.test(line.text) || line.text.length >= 32)) {
        lines.push(line);
        line = undefined;
      }
    }
  }
  if (line) lines.push(line);
  return lines;
}

export function readWorkScore(work: Work): Entry[] {
  const muted = new Set(work.tracks.filter((t) => t.muted).map((t) => t.id));
  const unit = 60 / work.bpm;
  const notes = work.notes.filter(n => !muted.has(n.track)).map(n => ({
    ...n, beat: n.beat * unit, length: n.length * unit
  }));
  return readSoundScore(notes, unit);
}

export function readSoundScore(notes: Sound[], unit = 1): Entry[] {
  const groups = new Map<number, Entry>();
  for (const note of notes) {
    const name = noteName(note.pitch).replace("♯", "#");
    const key = pitches.get(note.pitch) ?? {
      pitch: note.pitch, name, label: name, black: name.includes("#"), code: "", file: ""
    };
    let group = groups.get(note.beat);
    if (!group) {
      group = { keys: [], gap: 0, label: "", at: note.beat, notes: [] };
      groups.set(note.beat, group);
    }
    if (!group.keys.some(k => k.pitch === key.pitch)) group.keys.push(key);
    group.notes.push(note);
  }
  const entries = [...groups.values()].sort((a, b) => a.at - b.at);
  entries.forEach((entry, i) => {
    entry.keys.sort((a, b) => a.pitch - b.pitch);
    entry.label = entry.keys.map((k) => k.label).join("+");
    entry.gap = i
      ? Math.min(80, Math.round(((entry.at - entries[i - 1].at) / unit) * 16))
      : 0;
  });
  return entries;
}

const spacing = 9;
function staffPosition(key: PianoKey) {
  const octave = Math.floor(key.pitch / 12) - 1;
  const step = 7 * octave + "CDEFGAB".indexOf(key.name[0]);
  const bottom = 58;
  const line = (step - 30) / 2;
  const ledger: number[] = [];
  for (let n = -1; n >= line; n--) ledger.push(bottom - n * spacing);
  for (let n = 5; n <= line; n++) ledger.push(bottom - n * spacing);
  return {
    pitch: key.pitch,
    y: bottom - line * spacing,
    ledger,
    sharp: key.name.includes("#"),
  };
}

export function layoutManualScore(entries: Entry[]) {
  const sharps = new Set(
    entries.flatMap((e) => e.keys.filter((k) => k.black).map((k) => k.pitch)),
  );
  let x = 0,
    previousSpace = 0,
    top = 0,
    bottom = 71;
  const events = entries.map((entry, index) => {
    const space = Math.max(34, entry.label.length * 7 + 16);
    if (index) x += (previousSpace + space) / 2 + entry.gap;
    previousSpace = space;
    let previous = Infinity,
      displaced = false;
    const heads = entry.keys
      .map(staffPosition)
      .sort((a, b) => b.y - a.y)
      .map((p) => {
        displaced = previous - p.y <= spacing / 2 && !displaced;
        previous = p.y;
        top = Math.min(top, p.y - 12);
        bottom = Math.max(bottom, p.y + 10);
        return {
          ...p,
          natural: !p.sharp && sharps.has(p.pitch + 1),
          dx: displaced ? 9 : 0,
        };
      });
    return { ...entry, heads, space, x, index };
  });
  return { events, top, bottom, length: x };
}

// Return the last event at or before a position on the time or distance axis.
export function indexAt<Axis extends "x" | "at">(
  events: Record<Axis, number>[],
  position: number,
  axis: Axis,
) {
  let low = 0,
    high = events.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (events[mid][axis] <= position) low = mid + 1;
    else high = mid;
  }
  return Math.max(0, low - 1);
}
