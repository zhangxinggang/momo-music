import keys from "../../src/config/notes.js";
import { pitchOf, type Note, type Span } from "@momo/music-core";
import {
  defaultInstrument,
  gmSamples,
  instruments,
  isPianoSample,
  type InstrumentId,
} from "./instruments";
export {
  defaultInstrument,
  instruments,
  type InstrumentId,
} from "./instruments";

export function resolveInstrument(id?: string): InstrumentId {
  return instruments.find(instrument => instrument.id === id)?.id ?? defaultInstrument;
}

export const pianoKeys = keys
  .map((k) => ({
    name: k.name,
    pitch: pitchOf(k.name),
    label: k.key.replaceAll("<br>", ""),
    black: k.type === "black",
    code: k.keyCode,
    file: k.url.split("/").at(-1)!,
  }))
  .sort((a, b) => a.pitch - b.pitch);
type Voice = Pick<Note, "pitch" | "length" | "velocity" | "beat">;
let ctx: AudioContext;
let master: GainNode;
let uprightFilter: BiquadFilterNode;
let analyser: AnalyserNode;
let spectrum: Uint8Array<ArrayBuffer>;
export function readSpectrum(bands: Uint8Array) {
  bands.fill(0);
  if (!analyser || !sources.size || ctx.state !== "running") return;
  analyser.getByteFrequencyData(spectrum);
  // Group FFT bins by musical interval so low piano notes remain visible.
  const binHz = ctx.sampleRate / analyser.fftSize;
  for (let i = 0; i < bands.length; i++) {
    const low = Math.floor((32 * 256 ** (i / bands.length)) / binHz);
    const high = Math.min(
      spectrum.length,
      Math.max(
        low + 1,
        Math.ceil((32 * 256 ** ((i + 1) / bands.length)) / binHz),
      ),
    );
    for (let bin = low; bin < high; bin++)
      bands[i] = Math.max(bands[i], spectrum[bin]);
  }
}
const buffers = new Map<string, Promise<AudioBuffer>>();
const sources = new Set<AudioBufferSourceNode>();
let frame = 0,
  revision = 0,
  loudness = 0.72;
export function getVolume() {
  return loudness;
}
export function volume(value: number) {
  loudness = value;
  if (master) master.gain.value = value;
}
async function ready() {
  if (!ctx) {
    ctx = new AudioContext();
    master = ctx.createGain();
    master.gain.value = loudness;
    uprightFilter = ctx.createBiquadFilter();
    uprightFilter.type = "highshelf";
    uprightFilter.frequency.value = 1750;
    uprightFilter.gain.value = 7;
    uprightFilter.connect(master);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.72;
    spectrum = new Uint8Array(analyser.frequencyBinCount);
    master.connect(analyser);
    analyser.connect(ctx.destination);
  }
  await ctx.resume();
}
function sample(pitch: number, id: InstrumentId) {
  const piano = isPianoSample(id);
  const anchors: readonly { pitch: number; file: string }[] = piano
    ? pianoKeys
    : gmSamples;
  const key = anchors.reduce((best, k) =>
    Math.abs(k.pitch - pitch) < Math.abs(best.pitch - pitch) ? k : best,
  );
  const url =
    (piano ? "/samples/piano/" : "/samples/gm/" + id + "/") + key.file;
  let buffer = buffers.get(url);
  if (buffer) {
    buffers.delete(url);
  } else {
    buffer = fetch(url)
      .then((r) => {
        if (!r.ok) throw Error("无法读取乐器采样：" + key.file);
        return r.arrayBuffer();
      })
      .then((b) => ctx.decodeAudioData(b))
      .catch((e) => {
        if (buffers.get(url) === buffer) buffers.delete(url);
        throw e;
      });
  }
  buffers.set(url, buffer);
  if (buffers.size > 96) buffers.delete(buffers.keys().next().value!);
  return { buffer, base: key.pitch };
}
export async function prepareInstrument(id: InstrumentId) {
  await ready();
  const anchors = isPianoSample(id) ? pianoKeys : gmSamples;
  await Promise.all(anchors.map((k) => sample(k.pitch, id).buffer));
}
async function sound(
  pitch: number,
  length: number,
  velocity: number,
  at: number,
  rev: number,
  id: InstrumentId,
) {
  const { base, buffer } = sample(pitch, id);
  const data = await buffer;
  if (rev !== revision) return;
  const source = ctx.createBufferSource(),
    gain = ctx.createGain();
  const start = Math.max(at, ctx.currentTime),
    end = start + Math.max(0.04, length);
  source.buffer = data;
  source.playbackRate.value = 2 ** ((pitch - base) / 12);
  gain.gain.setValueAtTime(velocity, start);
  gain.gain.setTargetAtTime(0, end, 0.035);
  source.connect(gain);
  gain.connect(id === "treble_upright_piano" ? uprightFilter : master);
  sources.add(source);
  source.onended = () => {
    sources.delete(source);
    source.disconnect();
    gain.disconnect();
  };
  source.start(start);
  source.stop(end + 0.16);
}
export async function strike(
  pitch: number,
  id: InstrumentId = defaultInstrument,
) {
  const rev = revision;
  await ready();
  await sound(pitch, 1.6, 0.85, ctx.currentTime, rev, id);
}
export function stop() {
  revision++;
  cancelAnimationFrame(frame);
  for (const s of sources) {
    try {
      s.stop();
    } catch {}
  }
  sources.clear();
}
export type VocalPlayback = { audio: AudioBuffer; vocalLevel: number; accompanimentLevel: number };

export async function play(
  notes: Voice[],
  bpm: number,
  span: Span,
  loop: boolean,
  tick: (beat: number) => void,
  end: () => void,
  instrument: () => InstrumentId = () => defaultInstrument,
  vocal?: VocalPlayback,
) {
  stop();
  const rev = revision;
  await ready();
  const seq = (vocal?.accompanimentLevel === 0 ? [] : notes)
    .filter((n) => n.beat < span.end && n.beat + n.length > span.start)
    .map((n) => ({
      ...n,
      beat: Math.max(n.beat, span.start),
      length:
        Math.min(n.beat + n.length, span.end) - Math.max(n.beat, span.start),
    }))
    .sort((a, b) => a.beat - b.beat);
  await Promise.all(
    [...new Set(seq.map((n) => n.pitch))].map(
      (p) => sample(p, instrument()).buffer,
    ),
  );
  if (revision !== rev) return;
  const unit = 60 / bpm;
  let origin = ctx.currentTime + 0.05,
    index = 0;
  const vocalOffset = span.start * unit;
  if (vocal && vocal.vocalLevel > 0 && vocalOffset < vocal.audio.duration) {
    const source = ctx.createBufferSource();
    const level = ctx.createGain();
    level.gain.value = vocal.vocalLevel;
    source.buffer = vocal.audio;
    source.connect(level).connect(master);
    sources.add(source);
    source.onended = () => {
      source.disconnect();
      level.disconnect();
      sources.delete(source);
    };
    source.start(origin, vocalOffset, Math.min(vocal.audio.duration - vocalOffset, (span.end - span.start) * unit));
  }
  function schedule() {
    if (rev !== revision) return;
    let beat = span.start + (ctx.currentTime - origin) / unit;
    if (beat >= span.end) {
      if (!loop) {
        end();
        return;
      }
      origin += (span.end - span.start) * unit;
      index = 0;
      beat = span.start;
    }
    tick(Math.max(span.start, beat));
    while (index < seq.length && seq[index].beat <= beat + 0.18 / unit) {
      const n = seq[index++];
      void sound(
        n.pitch,
        n.length * unit,
        n.velocity * (vocal?.accompanimentLevel ?? 1),
        origin + (n.beat - span.start) * unit,
        rev,
        instrument(),
      );
    }
    frame = requestAnimationFrame(schedule);
  }
  schedule();
}

export async function decodeVocal(wav: ArrayBuffer) {
  const vocal = await new OfflineAudioContext(1, 1, 24_000).decodeAudioData(wav);
  const channels = Array.from({ length: vocal.numberOfChannels }, (_, index) => vocal.getChannelData(index));
  let peak = 0;
  for (const samples of channels) {
    for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  }
  const gain = peak > 0.65 ? 0.65 / peak : 1;
  for (const samples of channels) {
    for (let i = 0; i < samples.length; i++) samples[i] *= gain;
  }
  return vocal;
}
