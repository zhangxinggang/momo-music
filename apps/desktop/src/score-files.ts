import { writeMidi, type MidiEvent } from "midi-file";
import { clamp, totalBeats, type LyricCue, type Work } from "@momo/music-core";
import type { Sound } from "./scores";

type LyricAnchor = { at: number; gap: number; notes: Sound[] };

export function parseLyrics(source: string, entries: LyricAnchor[], title?: string): LyricCue[] {
  const offset = Number(source.match(/\[offset:\s*([+-]?\d+)\]/i)?.[1] ?? 0) / 1000;
  const cues: LyricCue[] = [];
  const plain: string[] = [];
  for (const line of source.split(/<br\s*\/?>|\r?\n/i)) {
    let text = line.trim();
    const times: number[] = [];
    for (const match of text.matchAll(/\[(\d+):(\d{2})(?:[.:](\d{1,3}))?\]/g)) {
      times.push(Number(match[1]) * 60 + Number(match[2]) + Number("0." + (match[3] ?? "0")));
    }
    text = text.replace(/^(?:\[[^\]]+\]\s*)+/, "").replace(/<\d+:\d{2}(?:[.:]\d+)?>/g, "").trim();
    if (!text) continue;
    if (!times.length) plain.push(text);
    for (const at of times) cues.push({ at: Math.max(0, at + offset), text });
  }
  if (cues.length) return cues.sort((a, b) => a.at - b.at);
  const notes = entries.filter(entry => entry.notes.length);
  if (title && plain.length > 1 && plain[0].startsWith(title)) plain.shift();
  if (!notes.length || !plain.length) return [];
  const phrases = notes.filter((entry, i) => i === 0 || entry.gap >= 24);
  const anchors = phrases.length >= plain.length ? phrases : notes;
  if (anchors.length >= plain.length) {
    return plain.map((text, i) => ({ text, at: anchors[Math.floor(i * anchors.length / plain.length)].at }));
  }
  const start = notes[0].at;
  const end = Math.max(...notes.at(-1)!.notes.map(note => note.beat + note.length));
  return plain.map((text, i) => ({ text, at: start + (end - start) * i / plain.length }));
}

export async function readLyricFile(file: File) {
  const data = new Uint8Array(await file.arrayBuffer());
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder("utf-16le").decode(data);
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder("utf-16be").decode(data);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return new TextDecoder("gb18030").decode(data);
  }
}

export function formatLrc(lyrics: LyricCue[]) {
  return lyrics.map(({ at, text }) => {
    const ms = Math.round(at * 1000);
    const minutes = String(Math.floor(ms / 60_000)).padStart(2, "0");
    const seconds = String(Math.floor(ms / 1000) % 60).padStart(2, "0");
    return `[${minutes}:${seconds}.${String(ms % 1000).padStart(3, "0")}]${text}`;
  }).join("\n");
}

const ppq = 480;
const encoder = new TextEncoder();
const midiText = (text: string) => Array.from(encoder.encode(text), byte => String.fromCharCode(byte)).join("");

function deltaTrack(events: { tick: number; event: MidiEvent }[], end = 0): MidiEvent[] {
  let previous = 0;
  const track = events.sort((a, b) => a.tick - b.tick).map(({ tick, event }) => {
    const deltaTime = tick - previous;
    previous = tick;
    return { ...event, deltaTime };
  });
  return [...track, { type: "endOfTrack", deltaTime: Math.max(0, end - previous) }];
}

export function exportMidi(work: Work, lyrics: LyricCue[]) {
  const tempo = Math.round(60_000_000 / work.bpm);
  const meta = deltaTrack([
    { tick: 0, event: { type: "trackName", text: midiText(work.title), deltaTime: 0 } },
    { tick: 0, event: { type: "setTempo", microsecondsPerBeat: tempo, deltaTime: 0 } },
    ...lyrics.map(({ at, text }) => ({
      tick: Math.round(at * ppq * 1_000_000 / tempo),
      event: { type: "lyrics" as const, text: midiText(text), deltaTime: 0 },
    })),
  ], work.mood?.snapshot ? totalBeats(work) * ppq : 0);
  const tracks = work.tracks.flatMap((track, i) => {
    const notes = work.notes.filter(note => note.track === track.id);
    if (!notes.length) return [];
    // MIDI channel 10 is reserved for percussion.
    let channel = i % 15;
    if (channel >= 9) channel++;
    return [deltaTrack([
      { tick: 0, event: { type: "trackName", text: midiText(track.name), deltaTime: 0 } },
      ...notes.flatMap(note => {
        const start = Math.round(note.beat * ppq);
        const end = Math.max(start + 1, Math.round((note.beat + note.length) * ppq));
        return [
          { tick: start, event: { type: "noteOn" as const, channel, noteNumber: note.pitch,
            velocity: clamp(Math.round(note.velocity * 127), 1, 127), deltaTime: 0 } },
          { tick: end, event: { type: "noteOff" as const, channel, noteNumber: note.pitch, velocity: 0, deltaTime: 0 } },
        ];
      }),
    ])];
  });
  return Uint8Array.from(writeMidi({ header: { format: 1, ticksPerBeat: ppq, numTracks: tracks.length + 1 }, tracks: [meta, ...tracks] }));
}

export function downloadScoreFile(data: BlobPart, title: string, extension: "mid" | "lrc") {
  const type = extension === "mid" ? "audio/midi" : "text/plain;charset=utf-8";
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = (title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim() || "曲谱") + "." + extension;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
