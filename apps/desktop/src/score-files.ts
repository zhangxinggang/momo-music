import { writeMidi, type MidiEvent } from "midi-file";
import { clamp, totalBeats, type LyricCue, type Work } from "@momo/music-core";
import { parts, partNames } from "@momo/music-core/arrangement";
import type { Sound } from "./scores";

type LyricAnchor = { at: number; gap: number; notes: Sound[] };

export function parseLyrics(source: string, entries: LyricAnchor[], title?: string): LyricCue[] {
  const offset = Number(source.match(/\[offset:\s*([+-]?\d+)\]/i)?.[1] ?? 0) / 1000;
  const cues: LyricCue[] = [];
  for (const line of source.split(/<br\s*\/?>|\r?\n/i)) {
    let text = line.trim();
    const times: number[] = [];
    for (const match of text.matchAll(/\[(\d+):(\d{2})(?:[.:](\d{1,3}))?\]/g)) {
      times.push(Number(match[1]) * 60 + Number(match[2]) + Number("0." + (match[3] ?? "0")));
    }
    text = text.replace(/^(?:\[[^\]]+\]\s*)+/, "").replace(/<\d+:\d{2}(?:[.:]\d+)?>/g, "").trim();
    if (!text) continue;
    for (const at of times) cues.push({ at: Math.max(0, at + offset), text });
  }
  return cues.sort((a,b)=>a.at-b.at);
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
  const gm:Record<string,number> = {acoustic_grand_piano:0, acoustic_piano:0, bright_acoustic_piano:1,
    electric_grand_piano:2, honkytonk_piano:3, electric_piano_1:4, electric_piano_2:5, celesta:8,
    glockenspiel:9, music_box:10, vibraphone:11, xylophone:13, dulcimer:15, harmonica:22,
    acoustic_guitar_nylon:24, acoustic_guitar_steel:25, electric_guitar_jazz:26, electric_guitar_clean:27,
    acoustic_bass:32, violin:40, orchestral_harp:46, soprano_sax:64, piccolo:72, koto:107, shanai:111,
    tinkle_bell:112, synth_drum:118, bird_tweet:123};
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
      ...(work.mood?.band?.sounds ? [{tick:0,event:{type:"programChange" as const,channel,programNumber:gm[work.mood.instrument] ?? 0,deltaTime:0}}] : []),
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
  const band = work.mood?.band;
  if (band && band.mode !== "off" && work.arrangement) {
    const programs = { bass: 32, chords: gm[band.sounds?.chords ?? ""] ?? (band.harmony === "guitar" ? 25 : 0),
      strings: gm[band.sounds?.strings ?? ""] ?? 48, drums: 0 };
    for (const [i, part] of parts.entries()) {
      const notes = work.arrangement.events.filter(n => n.part === part);
      if (!notes.length) continue;
      const channel = part === "drums" ? 9 : 10 + i;
      const mix = band.mix[part];
      tracks.push(deltaTrack([
        { tick: 0, event: { type: "trackName", text: midiText(partNames[part]), deltaTime: 0 } },
        { tick: 0, event: { type: "programChange", channel, programNumber: programs[part], deltaTime: 0 } },
        { tick: 0, event: { type: "controller", channel, controllerType: 7, value: Math.round(mix.level * 1.27), deltaTime: 0 } },
        { tick: 0, event: { type: "controller", channel, controllerType: 10, value: Math.round((mix.pan + 100) * .635), deltaTime: 0 } },
        ...notes.flatMap(n => {
          const tick = Math.round(n.beat * ppq);
          const off = Math.max(tick + 1, Math.round((n.beat + n.length) * ppq));
          return [
            { tick, event: { type: "noteOn" as const, channel, noteNumber: n.pitch, velocity: Math.max(1, Math.round(n.velocity * 127)), deltaTime: 0 } },
            { tick: off, event: { type: "noteOff" as const, channel, noteNumber: n.pitch, velocity: 0, deltaTime: 0 } },
          ];
        }),
      ], Math.round(totalBeats(work) * ppq)));
    }
  }
  return Uint8Array.from(writeMidi({ header: { format: 1, ticksPerBeat: ppq, numTracks: tracks.length + 1 }, tracks: [meta, ...tracks] }));
}

export function downloadScoreFile(data: BlobPart, title: string, extension: "mid" | "lrc" | "musicxml") {
  const type = extension === "mid" ? "audio/midi" : extension==="musicxml" ? "application/vnd.recordare.musicxml+xml" : "text/plain;charset=utf-8";
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = (title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim() || "曲谱") + "." + extension;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
