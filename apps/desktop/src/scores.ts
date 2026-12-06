import { parseMidi } from "midi-file";
import { Midi } from "@tonejs/midi";
import xmlScores from "../../../src/config/scorexml.js";
import midiScores from "../../../src/config/scoremidi.js";
import numberScores from "../../../src/config/scorenum.js";
import { pitchOf, type LyricCue } from "@momo/music-core";
export { default as manualScores } from "../../../src/config/scoremanual.js";
export type Sound = {
  pitch: number;
  beat: number;
  length: number;
  velocity: number;
};
type SoundScore = { notes: Sound[]; lyrics?: LyricCue[] };
type Score = { name: string; kind: string; load: () => Promise<SoundScore> };
type XmlNote = {
  duration: number;
  rest?: boolean;
  noteName?: string;
  chord?: boolean;
  tie?: string;
};
async function resource(url: string) {
  const r = await fetch(url.replace("/static/", "/"));
  if (!r.ok) throw Error("曲谱读取失败");
  return r;
}
async function xml(url: string) {
  const data = await (await resource(url)).json(),
    notes: Sound[] = [];
  let measureStart = 0;
  for (const measure of data.measures as Record<
    string,
    Record<string, XmlNote[]>
  >[]) {
    let end = measureStart;
    for (const staff of Object.values(measure))
      for (const voice of Object.values(staff)) {
        let cursor = measureStart,
          last = cursor;
        for (const n of voice) {
          const beat = n.chord ? last : cursor,
            length = Number(n.duration) / 1000,
            pitch = pitchOf(n.noteName ?? "");
          if (!Number.isFinite(length) || length <= 0) continue;
          if (!n.rest && Number.isFinite(pitch))
            notes.push({ beat, length, pitch, velocity: 0.72 });
          if (!n.chord) {
            last = beat;
            cursor += length;
          }
          end = Math.max(end, beat + length);
        }
      }
    measureStart = end;
  }
  return { notes };
}
function decodeMidiText(text: string) {
  const bytes = Uint8Array.from(text, c => c.charCodeAt(0));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("gb18030").decode(bytes);
  }
}

export function readMidi(data: ArrayBuffer) {
  const midi = new Midi(data);
  const lyrics: LyricCue[] = [];
  for (const track of parseMidi(new Uint8Array(data)).tracks) {
    let ticks = 0;
    for (const event of track) {
      ticks += event.deltaTime;
      if (event.type !== "lyrics") continue;
      const text = decodeMidiText(event.text);
      if (text.trim()) lyrics.push({ at: midi.header.ticksToSeconds(ticks), text: text.trim() });
    }
  }
  const tracks = midi.tracks.map(track => ({
    name: decodeMidiText(track.name),
    notes: track.notes.map((n) => ({
      beat: n.time,
      length: n.duration,
      pitch: n.midi,
      velocity: n.velocity,
    })),
  })).filter(track => track.notes.length);
  const notes = tracks.flatMap(track => track.notes);
  return { notes, tracks, lyrics: lyrics.sort((a, b) => a.at - b.at) };
}
export const scores: Score[] = [
  ...xmlScores.map((s) => ({
    name: s.name,
    kind: "钢琴谱",
    load: () => xml(s.url),
  })),
  ...midiScores.map((s) => ({
    name: s.name,
    kind: "MIDI",
    load: async () => readMidi(await (await resource(s.url)).arrayBuffer()),
  })),
  ...numberScores.map((s) => ({
    name: s.name,
    kind: "简谱",
    load: async () => {
      const notes: Sound[] = [];
      for (const voice of [s.mainTrack, s.backingTrack ?? []]) {
        let beat = 0;
        for (const token of voice) {
          const match = /([#b]?)([0-7])([<>]*)\(([\d.]+)\)/.exec(token);
          if (!match) continue;
          const length = (Number(match[4]) * 60) / Number(s.speed),
            degree = Number(match[2]);
          const octave = [...match[3]].reduce(
            (sum, ch) => sum + (ch === "<" ? 12 : -12),
            0,
          );
          if (degree)
            notes.push({
              beat,
              length,
              pitch:
                (s.step === "D" ? 62 : 60) +
                [0, 2, 4, 5, 7, 9, 11][degree - 1] +
                octave +
                (match[1] === "#" ? 1 : match[1] === "b" ? -1 : 0),
              velocity: 0.75,
            });
          beat += length;
        }
      }
      return { notes };
    },
  })),
];
