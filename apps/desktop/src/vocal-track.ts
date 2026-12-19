import { invoke } from "@tauri-apps/api/core";
import { decodeVocal, type VocalPlayback } from "@momo/audio-engine";
import { clamp, type Work } from "@momo/music-core";
import { storageKey } from "./product";

export const singerSettingsKey = storageKey("singer-settings");
export const singerDefaults = {
  voice: "female", steps: 8, guidance: 1.5, register: "original" as "auto" | "original" | "lower" | "higher" | "custom",
  precision: "auto" as "auto" | "q8" | "f16",
  pitchShift: 0, seed: 2026,
  randomSeed: false, threads: 0, vocalLevel: 85, accompanimentLevel: 40,
};
export type SingerSettings = typeof singerDefaults;
export type SingerVoice = { id: string; name: string; kind: "female" | "male" | "synthetic" | "custom" | "velvet" | "glass" | "diffsinger" };

export function readSingerSettings(): SingerSettings {
  try {
    const previous = JSON.parse(localStorage.getItem(singerSettingsKey) ?? "{}");
    const register = (["original", "lower", "higher", "custom"] as const).find(mode => mode === previous.register);
    const precision = (["auto", "q8", "f16"] as const).find(mode => mode === previous.precision);
    const legacyFast = !precision && previous.steps === 4 && previous.guidance === 0;
    return {
      voice: typeof previous.voice === "string" && previous.voice !== "default" ? previous.voice : singerDefaults.voice,
      steps: legacyFast ? singerDefaults.steps : limit(previous.steps, singerDefaults.steps, 1, 32),
      guidance: legacyFast ? singerDefaults.guidance : limit(previous.guidance, singerDefaults.guidance, 0, 6),
      register: register ?? (previous.register === undefined && previous.pitchShift ? "custom" : "original"),
      precision: precision ?? singerDefaults.precision,
      pitchShift: limit(previous.pitchShift, 0, -24, 24), seed: limit(previous.seed, 2026, 0, 2147483647),
      randomSeed: previous.randomSeed === true, threads: limit(previous.threads, 0, 0, 32),
      vocalLevel: limit(previous.vocalLevel, 85, 0, 100),
      accompanimentLevel: limit(previous.accompanimentLevel, previous.mix === "solo" ? 0 : 40, 0, 100),
    };
  } catch { return { ...singerDefaults }; }
}

function limit(value: unknown, fallback: number, min: number, max: number) {
  return typeof value === "number" && Number.isFinite(value) ? clamp(value, min, max) : fallback;
}

export function singerOptions(settings: SingerSettings) {
  const pitchShift = {
    auto: 0, original: 0, lower: -12, higher: 12,
    custom: Math.round(limit(settings.pitchShift, 0, -24, 24)),
  }[settings.register];
  return {
    voice: settings.voice, precision: settings.precision,
    steps: Math.round(limit(settings.steps, singerDefaults.steps, 1, 32)),
    guidance: limit(settings.guidance, singerDefaults.guidance, 0, 6), pitchShift,
    seed: settings.randomSeed ? crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff
      : Math.round(limit(settings.seed, 2026, 0, 2147483647)),
    threads: Math.round(limit(settings.threads, 0, 0, 32)),
  };
}

let decoded: { key: string; audio: Promise<AudioBuffer> } | undefined;
export async function loadVocalTrack(work: Work, settings = readSingerSettings()): Promise<VocalPlayback | undefined> {
  if (!work.vocal) return;
  const key = `${work.id}/${work.vocal.id}`;
  if (decoded?.key !== key) {
    const audio = invoke<ArrayBuffer>("load_singing", { workId: work.id, takeId: work.vocal.id }).then(decodeVocal);
    decoded = { key, audio };
    void audio.catch(() => { if (decoded?.audio === audio) decoded = undefined; });
  }
  return {
    audio: await decoded.audio,
    vocalLevel: settings.vocalLevel / 100,
    accompanimentLevel: settings.accompanimentLevel / 100,
  };
}
