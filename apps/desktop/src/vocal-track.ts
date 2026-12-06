import { invoke } from "@tauri-apps/api/core";
import { decodeVocal, type VocalPlayback } from "@momo/audio-engine";
import type { Work } from "@momo/music-core";
import { storageKey } from "./product";
import { singerDefaults, singerPreferences, type SingerSettings } from "./singer-preferences";
export { singerDefaults, singerOptions, type SingerSettings } from "./singer-preferences";

export const singerSettingsKey = storageKey("singer-settings");
export type SingerVoice = { id: string; name: string; kind: "female" | "male" | "synthetic" | "custom" | "velvet" | "glass" | "diffsinger" };

export function readSingerSettings(): SingerSettings {
  try {
    const previous = JSON.parse(localStorage.getItem(singerSettingsKey) ?? "{}");
    return singerPreferences(previous);
  } catch { return { ...singerDefaults }; }
}

let decoded: { key: string; audio: Promise<AudioBuffer> } | undefined;
export function loadMasterTrack(work: Work): Promise<AudioBuffer> {
  const takeId = work.vocal?.masterId;
  if (!takeId) throw Error("此作品没有成品母带。");
  const key = `master/${work.id}/${takeId}`;
  if (decoded?.key !== key) {
    const audio = invoke<ArrayBuffer>("load_singing", {workId:work.id,takeId})
      .then(bytes => new OfflineAudioContext(2,1,48_000).decodeAudioData(bytes));
    decoded = {key,audio};
    void audio.catch(() => { if (decoded?.audio === audio) decoded = undefined; });
  }
  return decoded.audio;
}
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
    bandTrimDb: work.vocal.bandTrimDb,
    autoMix: settings.autoMix,
    vocalLevel: settings.vocalLevel / 100,
    accompanimentLevel: settings.accompanimentLevel / 100,
  };
}
