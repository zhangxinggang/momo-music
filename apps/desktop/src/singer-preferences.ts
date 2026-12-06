import { clamp } from "@momo/music-core";

export const singerDefaults = {
  voice: "female", cantonese: false, steps: 16, guidance: 3, registerVersion: 2, tuningVersion: 1, register: "auto" as "auto" | "original" | "lower" | "higher" | "custom",
  precision: "auto" as "auto" | "q8" | "f16",
  pitchShift: 0, seed: 2026,
  randomSeed: false, threads: 0, vocalLevel: 85, accompanimentLevel: 56, autoMix: true,
};
export type SingerSettings = typeof singerDefaults;
export function singerPreferences(previous: Record<string, unknown>): SingerSettings {
  // Old versions persisted the default "original" even without a user selection.
  const register = (["auto", "original", "lower", "higher", "custom"] as const)
    .find(mode => mode === previous.register && (mode !== "original" || previous.registerVersion === 2));
  const precision = (["auto", "q8", "f16"] as const).find(mode => mode === previous.precision);
  // Upgrade the old shipping combination once. Explicitly saved choices made
  // after the upgrade can still use the same values.
  const legacyPreset = previous.tuningVersion === undefined && previous.mix !== "solo" &&
    previous.steps === 8 && previous.guidance === 1.5 &&
    previous.vocalLevel === 85 && previous.accompanimentLevel === 40;
  const legacyFast = !precision && previous.steps === 4 && previous.guidance === 0;
  return {
    cantonese: previous.cantonese === true && previous.voice !== "qixuan",
    voice: typeof previous.voice === "string" && previous.voice !== "default" ? previous.voice : singerDefaults.voice,
    steps: legacyFast || legacyPreset ? singerDefaults.steps : limit(previous.steps, singerDefaults.steps, 1, 32),
    guidance: legacyFast || legacyPreset ? singerDefaults.guidance : limit(previous.guidance, singerDefaults.guidance, 0, 6),
    registerVersion: singerDefaults.registerVersion, tuningVersion: singerDefaults.tuningVersion,
    register: register ?? (previous.register === undefined && !!previous.pitchShift ? "custom" : "auto"),
    precision: precision ?? singerDefaults.precision,
    pitchShift: limit(previous.pitchShift, 0, -24, 24), seed: limit(previous.seed, 2026, 0, 2147483647),
    randomSeed: previous.randomSeed === true, threads: limit(previous.threads, 0, 0, 32),
    vocalLevel: limit(previous.vocalLevel, singerDefaults.vocalLevel, 0, 100),
    autoMix: previous.autoMix !== false,
    accompanimentLevel: legacyPreset ? singerDefaults.accompanimentLevel : limit(previous.accompanimentLevel, previous.mix === "solo" ? 0 : singerDefaults.accompanimentLevel, 0, 100),
  };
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

export function withRecommendedLevels(settings: SingerSettings): SingerSettings {
  const { steps, guidance, vocalLevel, accompanimentLevel } = singerDefaults;
  return { ...settings, steps, guidance, vocalLevel, accompanimentLevel };
}
