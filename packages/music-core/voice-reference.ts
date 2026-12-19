import { mandarinPhones } from "@momo/music-core/singing";

export interface VoiceAnalysis {
  wav: string;
  start: number;
  text: string;
  f0: number[];
  times: number[];
  energy: number[];
  voiced: number;
}

export function voiceMetadata(analysis: VoiceAnalysis, lyrics: string) {
  const chars = [...lyrics.replace(/[\p{P}\s]/gu, "")];
  const { f0, times, energy } = analysis;
  const size = f0.length;
  if (!size || size > 1500 || size !== energy.length || f0.some(p => !Number.isFinite(p) || p < 0 || p > 1000))
    throw Error("音高数据无效，请重新分析。");
  if (!chars.length || chars.length > Math.min(100, size / 4)) throw Error("请核对选区内实际唱出的汉字，字数与时长不匹配。");
  const phones = mandarinPhones(chars.join(""));
  const useTiming = chars.length === times.length && times.every((v, i) =>
    Number.isFinite(v) && v >= 0 && v * 50 < size && (!i || v > times[i-1]));
  // If text length changed, redistribute syllables over voiced time, skipping breaths.
  const weighted = [0];
  for (const hz of f0) weighted.push(weighted.at(-1)! + (hz ? 1 : .06));
  const boundaries = [0];
  for (let i = 1; i < chars.length; i++) {
    const target = useTiming ? Math.round(times[i] * 50)
      : weighted.findIndex(t => t >= weighted[size] * i / chars.length);
    const min = boundaries.at(-1)! + 4, max = size - (chars.length - i) * 4;
    let best = Math.max(min, Math.min(max, target));
    const cost = (at: number) => energy[at] + .08 * Math.abs(at - target);
    for (let j = Math.max(min, target - 5); j <= Math.min(max, target + 5); j++)
      if (cost(j) < cost(best)) best = j;
    boundaries.push(best);
  }
  boundaries.push(size);
  const events: { text: string; phone: string; type: number; pitch: number; frames: number }[] = [];
  function rest(frames: number) {
    if (!frames) return;
    const last = events.at(-1);
    if (last?.type === 1) last.frames += frames;
    else events.push({ text: "<SP>", phone: "<SP>", type: 1, pitch: 0, frames });
  }
  chars.forEach((text, i) => {
    const a = boundaries[i], b = boundaries[i+1];
    let first = a, last = b;
    while (first < b && !f0[first]) first++;
    while (last > first && !f0[last-1]) last--;
    if (last - first < 4) { first = a; last = b; }
    if (first - a < 7) first = a;
    if (b - last < 7) last = b;
    rest(first - a);
    // Keep sustained pitch changes as melismas. Short excursions are usually vibrato.
    let start = first;
    const midi = (hz: number) => Math.round(69 + 12 * Math.log2(hz / 440));
    const pitchAt = (from: number, to: number) => {
      const hz = f0.slice(from, to).filter(Boolean).sort((x,y) => x-y);
      return hz.length ? midi(hz[Math.floor(hz.length / 2)]) : 0;
    };
    function add(end: number) {
      const pitch = pitchAt(start, end) || pitchAt(Math.max(0, start-10), end+10) || 60;
      events.push({text, phone: phones[i], type: start === first ? 2 : 3, pitch, frames: end-start});
      start = end;
    }
    for (let j = first + 9; j + 9 < last; j++) {
      const prev = pitchAt(j-8, j), next = pitchAt(j, j+8);
      if (prev && next && Math.abs(prev-next) >= 2) { add(j); j += 8; }
    }
    add(last);
    rest(b-last);
  });
  if (events.reduce((n,e) => n + e.frames, 0) !== size) throw Error("标注与录音时长不一致。");
  return [{ index: "reference", language: "Mandarin", time: [0, size * 20],
    text: events.map(e => e.text).join(" "), phoneme: events.map(e => e.phone).join(" "),
    duration: events.map(e => (e.frames * .02).toFixed(3)).join(" "),
    note_pitch: events.map(e => e.pitch).join(" "), note_type: events.map(e => e.type).join(" "),
    f0: f0.map(p => p.toFixed(1)).join(" ") }];
}
