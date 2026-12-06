import { activeParts, mixGain, type Band, type Arrangement, type Part } from "@momo/music-core/arrangement";
import keys from "../../src/config/notes.js";
import { applyCurve, vocalProfile } from "#vocal-profile";
import { pitchOf, type Note, type Span } from "@momo/music-core";
import {
  defaultInstrument,
  gmSamples,
  instruments,
  isPianoSample,
  type InstrumentId,
} from "#instruments";
export {
  defaultInstrument,
  instruments,
  type InstrumentId,
} from "#instruments";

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
let printBus: GainNode;
let roomReturn: GainNode | undefined;
let roomImpulse: AudioBuffer | undefined;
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
type ActiveVoice = { source: AudioBufferSourceNode; level: GainNode; start: number; stopAt: number; release: number };
const sources = new Set<ActiveVoice>();
let frame = 0,
  revision = 0,
  loudness = 0.82;
export function getVolume() {
  return loudness;
}
export function volume(value: number) {
  loudness = value;
  if (master) master.gain.value = value;
  if (printBus) printBus.gain.value = value;
}
async function ready() {
  if (!ctx) {
    ctx = new AudioContext();
    master = ctx.createGain();
    master.gain.value = loudness;
    uprightFilter = ctx.createBiquadFilter();
    uprightFilter.type = "highshelf";
    uprightFilter.frequency.value = 1750;
    uprightFilter.gain.value = 3;
    uprightFilter.connect(master);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.72;
    spectrum = new Uint8Array(analyser.frequencyBinCount);
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -9;
    compressor.knee.value = 15;
    compressor.ratio.value = 3;
    compressor.attack.value = .008;
    compressor.release.value = .16;
    master.connect(compressor).connect(analyser);
    // The finished mix is already limited. Share the volume and meter only.
    printBus = ctx.createGain();
    printBus.gain.value = loudness;
    printBus.connect(analyser);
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
function connectVoice(source: AudioBufferSourceNode, level: GainNode, start: number, release: number, target: AudioNode = master) {
  const voice = { source, level, start, release, stopAt: Infinity };
  source.connect(level).connect(target);
  sources.add(voice);
  source.onended = () => {
    sources.delete(voice);
    source.disconnect();
    level.disconnect();
  };
  return voice;
}

function releaseVoice(voice: ActiveVoice, at: number, release = voice.release) {
  if (!sources.has(voice) || at >= voice.stopAt) return;
  const nominalEnd = at < voice.start ? at : at + release * 5;
  voice.stopAt = Math.min(nominalEnd, voice.stopAt);
  if (at >= voice.start) {
    voice.level.gain.cancelAndHoldAtTime(at);
    voice.level.gain.setTargetAtTime(0, at, release);
  }
  voice.source.stop(voice.stopAt);
}

const sustained = new Set<InstrumentId>(["harmonica", "violin", "soprano_sax", "piccolo", "shanai"]);

async function startNote(
  pitch: number,
  velocity: number,
  at: number,
  rev: number,
  id: InstrumentId,
) {
  const { base, buffer } = sample(pitch, id);
  const data = await buffer;
  if (rev !== revision) return;
  return startSample(pitch, velocity, at, id, base, data);
}
function startSample(
  pitch: number, velocity: number, at: number, id: InstrumentId,
  base: number, data: AudioBuffer, output?: AudioNode,
) {
  const source = ctx.createBufferSource(), level = ctx.createGain();
  const start = Math.max(at, ctx.currentTime);
  source.buffer = data;
  source.playbackRate.value = 2 ** ((pitch - base) / 12);
  const isSustained = sustained.has(id);
  level.gain.value = 0;
  level.gain.setValueAtTime(0, start);
  level.gain.linearRampToValueAtTime(velocity, start + (isSustained ? 0.014 : 0.004));
  const voice = connectVoice(source, level, start, isSustained ? 0.10 : 0.075,
    output ?? (id === "treble_upright_piano" ? uprightFilter : master));
  source.start(start);
  return voice;
}
async function sound(pitch: number, length: number, velocity: number, at: number, rev: number, id: InstrumentId) {
  const voice = await startNote(pitch, velocity, at, rev, id);
  if (voice) releaseVoice(voice, voice.start + Math.max(0.04, length));
}

export function holdKey(pitch: number, id: InstrumentId = defaultInstrument) {
  const rev = revision;
  let voice: ActiveVoice | undefined, released = false;
  const readyToPlay = ready().then(() => startNote(pitch, .78, ctx.currentTime, rev, id)).then(note => {
    voice = note;
    if (voice && released) releaseVoice(voice, Math.max(ctx.currentTime, voice.start + .045));
  });
  return {
    ready: readyToPlay,
    release() {
      if (released) return;
      released = true;
      if (voice) releaseVoice(voice, Math.max(ctx.currentTime, voice.start + .045));
    },
  };
}

export async function strike(
  pitch: number,
  id: InstrumentId = defaultInstrument,
) {
  const rev = revision;
  await ready();
  await sound(pitch, 0.85, 0.8, ctx.currentTime, rev, id);
}
export function stop() {
  revision++;
  cancelAnimationFrame(frame);
  meters.clear();
  if (roomReturn) {
    roomReturn.gain.cancelScheduledValues(ctx.currentTime);
    roomReturn.gain.setTargetAtTime(0, ctx.currentTime, .008);
    roomReturn = undefined;
  }
  if (ctx) for (const voice of sources) releaseVoice(voice, ctx.currentTime, .012);
}
export type VocalPlayback = { audio: AudioBuffer; vocalLevel: number; accompanimentLevel: number; bandTrimDb?: number; autoMix?: boolean };

// A short, diffuse return leaves a dry centre. The first 35 ms stay clear
// for consonants. Filter only the reflections so sibilants do not linger.
function vocalRoom(input: AudioNode, output: AudioNode) {
  if (!roomImpulse) {
    const rate = ctx.sampleRate;
    roomImpulse = ctx.createBuffer(2, rate, rate);
    let seed = 383;
    for (let ch = 0; ch < 2; ch++) {
      const samples = roomImpulse.getChannelData(ch);
      let energy = 0;
      for (let i = Math.round(.035 * rate); i < rate; i++) {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        samples[i] = (seed / 2147483648 - 1) * Math.exp(-6.5*i/rate);
        energy += samples[i] ** 2;
      }
      const scale = 1 / Math.sqrt(energy);
      for (let i = 0; i < rate; i++) samples[i] *= scale;
    }
  }
  const low = ctx.createBiquadFilter(), high = ctx.createBiquadFilter();
  low.type = "highpass";
  low.frequency.value = 320;
  high.type = "lowpass";
  high.frequency.value = 5700;
  const reverb = ctx.createConvolver();
  reverb.normalize = false;
  reverb.buffer = roomImpulse;
  const wet = ctx.createGain();
  wet.gain.value = .155;
  input.connect(low).connect(high).connect(reverb).connect(wet).connect(output);
  roomReturn = wet;
  return wet;
}

// Keep authored trim independent from the automatic mix for raw takes.
export function vocalBalance(vocal: VocalPlayback | undefined, mode?: Band["mode"]) {
  if (mode !== "band" || !vocal || vocal.vocalLevel <= 0 || vocal.accompanimentLevel <= 0)
    return { band: 1, voice: 1, equalize: false };
  const db = Number.isFinite(vocal.bandTrimDb) ? Math.max(0, Math.min(9, vocal.bandTrimDb!)) : 0;
  const lift = Math.min(5, db * .68);
  return { band: 10 ** (lift / 20), voice: 10 ** ((lift-db) / 20), equalize: true };
}

// A short mono drum/bass kit. Scheduling uses the same audio clock as the melody.
const rhythmBuffers = new Map<string,AudioBuffer>();
type Hit = "kick" | "snare" | "clap" | "hat" | "open" | "crash" | "tom" | "bass";
const drums: Record<number, Hit> = { 36: "kick", 38: "snare", 39: "clap", 42: "hat", 46: "open", 49: "crash", 43: "tom", 45: "tom" };
function rhythmHit(kind: Hit, when:number, pitch:number, gain:number, maxSeconds:number, output: AudioNode = master) {
  const key=kind+pitch;
  let buffer=rhythmBuffers.get(key);
  if (!buffer) {
    const rate=ctx.sampleRate, duration = { bass:.32, kick:.27, snare:.17, clap:.27, hat:.075, open:.36, crash:1.45, tom:.34 }[kind];
    buffer=ctx.createBuffer(1,Math.ceil(rate*duration),rate);
    const dst=buffer.getChannelData(0); let phase=0, seed=17, prev=0, palm=0, room=0;
    for(let i=0;i<dst.length;i++){
      const t=i/rate; seed=(Math.imul(1664525,seed)+1013904223)>>>0;
      const noise=seed/2147483648-1, hi=(noise-prev)*.5; prev=noise;
      if (kind === "clap") {
        palm += (noise-palm)*(1-Math.exp(-2*Math.PI*3100/rate));
        room += (palm-room)*(1-Math.exp(-2*Math.PI*740/rate));
        const burst = t < .034 ? Math.exp(-210*(t%.0115)) : .52*Math.exp(-19*(t-.034));
        dst[i] = (palm-room)*burst*.9;
        continue;
      }
      const hz=kind==="kick"?46+95*Math.exp(-t*47):440*2**((pitch-69)/12);
      phase+=2*Math.PI*hz/rate;
      const v=(kind==="hat" || kind==="open" || kind==="crash")?hi:kind==="snare"?.7*hi+.3*Math.sin(2*Math.PI*168*t):Math.sin(phase)+(kind==="bass"?.2*Math.sin(2*phase):0);
      dst[i]=v*Math.exp(-5*t/duration)*Math.min(1,t*600);
    }
    rhythmBuffers.set(key,buffer);
  }
  const source=ctx.createBufferSource(), level=ctx.createGain(); level.gain.value=gain;
  source.buffer=buffer; connectVoice(source,level,when,.008,output);source.start(when,0,Math.min(maxSeconds,buffer.duration));
}

export type RhythmPlayback = { bpm:number; key:string; style?:string; sections?: {role:string;start:number;end:number}[]; band?: Band; arrangement?: Arrangement };
const meters = new Map<Part, AnalyserNode>();
const meterData = new Float32Array(256);
export function partLevel(part: Part) {
  const meter = meters.get(part);
  if (!meter) return 0;
  meter.getFloatTimeDomainData(meterData);
  return meterData.reduce((peak, x) => Math.max(peak, Math.abs(x)), 0);
}

// Drum transients already dominate the sample peaks. Bring out the pitched
// parts separately, keeping the user's channel faders and pan positions.
const supportDb: Record<Part, number> = { drums: 3.5, bass: 8, chords: 10, strings: 8 };
async function prepareBand(rhythm: RhythmPlayback, bpm: number, span: Span, level: number, rev: number, output: AudioNode, autoMix: boolean) {
  const band = rhythm.band!;
  const partGain = (part: Part) => mixGain(band, part) * level *
    (autoMix && !band.mix[part].solo ? 10 ** (supportDb[part] / 20) : 1);
  const ratio = bpm / rhythm.bpm;
  const sounds: Record<Exclude<Part, "drums">, InstrumentId> = {
    bass: "acoustic_bass",
    chords: band.sounds?.chords ? resolveInstrument(band.sounds.chords)
      : band.harmony === "piano" ? "acoustic_grand_piano" : "acoustic_guitar_steel",
    strings: band.sounds?.strings ? resolveInstrument(band.sounds.strings) : "violin",
  };
  const events = rhythm.arrangement!.events.map(n => ({
    ...n, beat: n.beat * ratio, length: n.length * ratio,
  })).filter(n => n.beat < span.end && (n.beat >= span.start - 1e-7 ||
    (n.part !== "drums" && n.beat + n.length > span.start)));
  const samples = new Map<string, { id: InstrumentId; data: AudioBuffer; base: number }>();
  const pitched = new Map(events.filter(n => n.part !== "drums").map(n => [n.part + n.pitch, n]));
  await Promise.all([...pitched].map(async ([key, n]) => {
    let id = sounds[n.part as keyof typeof sounds];
    let anchor = sample(n.pitch, id);
    let data: AudioBuffer;
    try { data = await anchor.buffer; }
    catch {
      id = defaultInstrument;
      anchor = sample(n.pitch, id);
      data = await anchor.buffer;
      console.warn("伴奏采样不可用，已回退到钢琴", key);
    }
    samples.set(key, { id, data, base: anchor.base });
  }));
  if (rev !== revision) return;
  const buses = activeParts(band).map(part => {
    const gain = ctx.createGain(), pan = ctx.createStereoPanner(), meter = ctx.createAnalyser();
    meter.fftSize = 256;
    gain.gain.value = partGain(part);
    gain.connect(pan).connect(meter).connect(output);
    meters.set(part, meter);
    return { part, gain, pan, previous: gain.gain.value };
  });
  let index = 0;
  return (beat: number, origin: number, reset: boolean) => {
    if (reset) index = 0;
    for (const bus of buses) {
      const { part, gain, pan } = bus;
      const target = partGain(part);
      if (target !== bus.previous) {
        bus.previous = target;
        gain.gain.setTargetAtTime(target, ctx.currentTime, .008);
      }
      pan.pan.value = band.mix[part].pan / 100;
    }
    const unit = 60 / bpm;
    while (index < events.length && events[index].beat <= beat + .18 / unit) {
      const n = events[index++];
      const at = origin + (Math.max(n.beat, span.start) - span.start) * unit;
      const until = origin + (Math.min(span.end, n.beat + n.length) - span.start) * unit;
      const bus = buses.find(b => b.part === n.part)?.gain;
      if (!bus || until <= ctx.currentTime) continue;
      if (n.part === "drums") rhythmHit(drums[n.pitch], at, n.pitch, n.velocity, until - at, bus);
      else {
        const { id, base, data } = samples.get(n.part + n.pitch)!;
        const voice = startSample(n.pitch, n.velocity, at, id, base, data, bus);
        releaseVoice(voice, until, n.part === "strings" ? .075 : .032);
      }
    }
  };
}
export async function play(
  notes: Voice[],
  bpm: number,
  span: Span,
  loop: boolean,
  tick: (beat: number) => void,
  end: () => void,
  instrument: () => InstrumentId = () => defaultInstrument,
  vocal?: VocalPlayback,
  rhythm?: RhythmPlayback,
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
  const mixOut = ctx.createGain();
  mixOut.connect(master);
  const singing = !!vocal?.vocalLevel;
  const balance = vocalBalance(vocal, rhythm?.band?.mode);
  const profile = balance.equalize && rhythm?.arrangement && vocal && vocal.autoMix !== false &&
    vocal.bandTrimDb == null ? vocalProfile(vocal.audio) : undefined;
  let presenceGain: AudioParam | undefined;
  let bandOutput: AudioNode = mixOut;
  if (balance.equalize) {
    // Shape only the instruments. Keep kick and bass from masking the quieter
    // midrange parts as the band comes forward.
    const bass = ctx.createBiquadFilter(), presence = ctx.createBiquadFilter();
    bass.type = "lowshelf";
    bass.frequency.value = 170;
    bass.gain.value = -4;
    presence.type = "peaking";
    presence.frequency.value = 2450;
    presence.gain.value = -2;
    presenceGain = presence.gain;
    bass.connect(presence).connect(mixOut);
    bandOutput = bass;
  }
  // Sparse arrangements have less simultaneous energy. Only compensate while a
  // singer is present, and leave dense bands and explicit solo playback alone.
  const density = rhythm?.band?.density ?? 100;
  const trimDb = singing && rhythm?.band?.mode === "band"
    ? Math.min(6.5,Math.max(0,(88-density)*.13)) : 0;
  const accompaniment = (vocal?.accompanimentLevel ?? 1) * 10 ** (trimDb/20) * balance.band;
  const backing = accompaniment * (singing ? .82 : 1);
  const band = rhythm?.band && rhythm.arrangement ? await prepareBand(rhythm, bpm, span, backing, rev, bandOutput, !!profile) : undefined;
  if (revision !== rev) return;
  const unit = 60 / bpm;
  // A soloed backing track also silences the lead and voice without interrupting their clocks.
  const foreground = ctx.createGain();
  const voiceOutput = balance.equalize ? ctx.createGain() : foreground;
  const room = profile ? vocalRoom(voiceOutput, mixOut) : undefined;
  if (voiceOutput !== foreground) {
    const clarity = ctx.createBiquadFilter();
    clarity.type = "peaking";
    clarity.frequency.value = 2900;
    clarity.gain.value = 1.55;
    const body = ctx.createBiquadFilter();
    body.type = "peaking";
    body.frequency.value = 335;
    body.gain.value = -1.3;
    voiceOutput.connect(body).connect(clarity).connect(mixOut);
  }
  let solo = false;
  let bright: BiquadFilterNode | undefined;
  if (foreground) {
    foreground.connect(bandOutput);
    bright = ctx.createBiquadFilter();
    bright.type = "highshelf";
    bright.frequency.value = uprightFilter.frequency.value;
    bright.gain.value = uprightFilter.gain.value;
    bright.connect(foreground);
  }
  // Only the melody is replaced. Keep the vocal, percussion and transport on their original clock.
  const scheduled = new Map<Voice, ActiveVoice | undefined>();
  let timbre = instrument();
  let generation = 0;
  async function queueNote(note: Voice) {
    scheduled.set(note, undefined);
    const current = generation;
    const { base, buffer } = sample(note.pitch, timbre);
    const data = await buffer;
    if (rev !== revision || current !== generation) return;
    const at = origin + (note.beat - span.start) * unit;
    const until = at + note.length * unit;
    if (until <= ctx.currentTime) {
      scheduled.delete(note);
      return;
    }
    const guideLevel = !singing ? 1 : !band ? .52 : profile ? .44 : .26;
    const voice = startSample(note.pitch, note.velocity * accompaniment * guideLevel, at, timbre, base, data,
      timbre === "treble_upright_piano" ? bright : foreground);
    releaseVoice(voice, until);
    scheduled.set(note, voice);
  }
  let origin = ctx.currentTime + 0.05,
    index = 0;
  if (!loop) {
    const duration = (span.end - span.start) * unit;
    const fade = Math.min(duration * .08, duration >= 12 ? 1.35 : .18);
    // Section positions are score beats. The reader passes its transport in seconds.
    const sections = rhythm?.sections ?? [];
    const peak = sections.filter(s=>s.role==="chorus").at(-1);
    const toSeconds = 60 / (rhythm?.bpm ?? bpm);
    let previous = 1;
    if (peak) for (const section of sections) {
      const start = section.start * toSeconds - span.start * unit;
      if(section.end * toSeconds <= span.start * unit || start >= duration-fade)continue;
      const gain = section===peak ? 1.38 : section.role==="chorus" ? 1.18 :
        section.role==="bridge" ? .92 : section.role==="outro" ? .94 : 1;
      if(start>0)mixOut.gain.setValueAtTime(previous,origin+Math.max(0,start-.18));
      mixOut.gain.linearRampToValueAtTime(gain,origin+Math.max(0,start));
      previous=gain;
    }
    mixOut.gain.setValueAtTime(previous, origin + duration - fade);
    mixOut.gain.linearRampToValueAtTime(0, origin + duration);
  }
  const step = rhythm ? bpm/rhythm.bpm/2 : Infinity;
  let stepIndex = rhythm ? Math.ceil(span.start/step-1e-8) : 0;
  const tonic = pitchOf((/^([A-G][#b]?)/.exec(rhythm?.key??"C")?.[1]??"C")+"2");
  const vocalOffset = span.start * unit;
  function schedulePresence(at: number) {
    if (!profile || !presenceGain || !vocal || solo) return;
    const offset = vocalOffset + at - origin;
    const duration = Math.min(vocal.audio.duration, span.end * unit) - offset;
    if (duration <= 0) return;
    applyCurve(presenceGain, profile.presence, at, offset, duration);
    presenceGain.linearRampToValueAtTime(0, at + duration);
  }
  function startVocal() {
    if (!vocal || vocal.vocalLevel <= 0 || vocalOffset >= vocal.audio.duration) return;
    const source = ctx.createBufferSource();
    const level = ctx.createGain();
    level.gain.value = vocal.vocalLevel * balance.voice;
    source.buffer = vocal.audio;
    const duration = Math.min(vocal.audio.duration - vocalOffset, (span.end - span.start) * unit);
    let output = voiceOutput;
    if (profile && presenceGain) {
      output = ctx.createGain();
      output.connect(voiceOutput);
      applyCurve(output.gain, profile.gain, origin, vocalOffset, duration);
      schedulePresence(origin);
    }
    connectVoice(source, level, origin, .012, output);
    source.start(origin, vocalOffset, duration);
  }
  startVocal();
  function schedule() {
    if (rev !== revision) return;
    let beat = span.start + (ctx.currentTime - origin) / unit;
    const wrap = beat >= span.end;
    if (wrap) {
      if (!loop) {
        end();
        return;
      }
      origin += (span.end - span.start) * unit;
      startVocal();
      generation++;
      scheduled.clear();
      index = 0; stepIndex = Math.ceil(span.start/step-1e-8);
      beat = span.start;
    }
    tick(Math.max(span.start, beat));
    const selected = instrument();
    if (selected !== timbre) {
      generation++;
      timbre = selected;
      // Replay only the remaining portion of held notes and the look-ahead window.
      for (const [note, voice] of scheduled) {
        if (voice) releaseVoice(voice, ctx.currentTime, .008);
        if (note.beat + note.length > beat) void queueNote(note);
        else scheduled.delete(note);
      }
    }
    for (const [note, voice] of scheduled) {
      if (voice && !sources.has(voice)) scheduled.delete(note);
    }
    if (foreground && rhythm?.band) {
      const mix = rhythm.band.mix;
      const next = activeParts(rhythm.band).some(part => mix[part].solo);
      if (next !== solo) {
        solo = next;
        if (profile && presenceGain) {
          presenceGain.cancelAndHoldAtTime(ctx.currentTime);
          if (solo) presenceGain.setTargetAtTime(-2, ctx.currentTime, .01);
          else schedulePresence(Math.max(origin, ctx.currentTime));
        }
        foreground.gain.setTargetAtTime(solo ? 0 : 1, ctx.currentTime, .005);
        room?.gain.setTargetAtTime(solo ? 0 : .155, ctx.currentTime, .005);
        if (voiceOutput !== foreground) voiceOutput.gain.setTargetAtTime(solo ? 0 : 1, ctx.currentTime, .005);
      }
    }
    band?.(beat, origin, wrap);
    while(!band && rhythm && stepIndex*step < span.end && stepIndex*step<=beat+.18/unit){
      const pos=stepIndex*step, sub=stepIndex++%8, at=origin+(pos-span.start)*unit, left=(span.end-pos)*unit;
      const level=backing;
      if(sub%2===0 || rhythm.style!=="ballad") rhythmHit("hat",at,0,.065*level,left,mixOut);
      if(sub===0||sub===4||rhythm.style==="dance"&&sub%2===0) rhythmHit("kick",at,0,.39*level,left,mixOut);
      if(sub===2||sub===6) rhythmHit("snare",at,0,.24*level,left,mixOut);
      if(sub===0||sub===4||rhythm.style==="dance"&&sub===7) rhythmHit("bass",at,tonic+(sub===4?7:0),.22*level,left,mixOut);
    }
    while (index < seq.length && seq[index].beat <= beat + 0.18 / unit) {
      void queueNote(seq[index++]);
    }
    frame = requestAnimationFrame(schedule);
  }
  schedule();
}

export async function playMaster(audio: AudioBuffer, from: number, tick: (seconds:number)=>void, end: ()=>void) {
  stop();
  const rev = revision;
  await ready();
  if (rev !== revision) return;
  const offset = Math.max(0,from);
  if (offset >= audio.duration) { end(); return; }
  const source = ctx.createBufferSource();
  source.buffer = audio;
  const start = ctx.currentTime + .02;
  connectVoice(source,ctx.createGain(),start,.012,printBus);
  source.start(start,offset);
  function update() {
    if (rev !== revision) return;
    const position = offset + Math.max(0,ctx.currentTime-start);
    if (position >= audio.duration) { end(); return; }
    tick(position);
    frame = requestAnimationFrame(update);
  }
  update();
}

export async function decodeVocal(wav: ArrayBuffer) {
  const vocal = await new OfflineAudioContext(1, 1, 48_000).decodeAudioData(wav);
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
