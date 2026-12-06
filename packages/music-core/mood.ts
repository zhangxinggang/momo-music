import { clamp, newWork, parseModelResult, pitchOf, uid, type MoodDraft, type MoodPoint, type Note, type ScoreSection, type SectionRole } from "@momo/music-core";
import { applyRequestedKey, applyPop, popPrompt, profileFor } from "@momo/music-core/pop";
import { newBand } from "@momo/music-core/arrangement";
import { activeCurve, curveHeight, moodCubics, moodTimeline, phraseState, followState } from "@momo/music-core/mood-curve";

export const defaultMoodDuration = 180;
export const maxMoodDuration = 600;
export const maxMoodTempoMultiplier = 2;
const sectionRoles = ["intro", "verse", "chorus", "bridge", "outro"] as const;
const phraseBeats = 16;
const grid = 0.25;
const majorScale = [0, 2, 4, 5, 7, 9, 11];
const minorScale = [0, 2, 3, 5, 7, 8, 10];
export const handPlayLow = 55;
export const handPlayHigh = 76;

export function newMoodWork(instrument: string) {
  const work = newWork();
  work.mood = { curve: [], scene: "", durationSeconds: defaultMoodDuration, band: newBand(), instrument };
  return work;
}

export function clockLabel(seconds: number) {
  const time = Math.max(0, Math.floor(seconds + 1e-6));
  return `${String(Math.floor(time / 60)).padStart(2, "0")}:${String(time % 60).padStart(2, "0")}`;
}

// Keep evenly spaced samples and each window's extreme points. No samples are
// invented before the stroke starts or after it ends.
function describeCurve(curve: MoodPoint[]) {
  const cubics = moodCubics(curve);
  const buckets = Array.from({ length: 24 }, () => [] as MoodPoint[]);
  for (const point of curve) buckets[Math.min(23, Math.floor(point.x * 24))].push(point);
  const samples = buckets.flatMap(bucket => {
    if (!bucket.length) return [];
    const low = bucket.reduce((a, b) => a.y <= b.y ? a : b);
    const high = bucket.reduce((a, b) => a.y >= b.y ? a : b);
    return [...new Set([bucket[0], low, high, bucket.at(-1)!])];
  });
  for (let i = 1; i < 24; i++) {
    const x = i / 24;
    const y = curveHeight(cubics, x);
    if (y !== undefined) samples.push({ x, y });
  }
  return samples.sort((a, b) => a.x - b.x).map(p => [
    +p.x.toFixed(3), +p.y.toFixed(3),
  ]);
}

type MoodInput = Pick<MoodDraft, "drawMode" | "waveform" | "curve" | "scene" | "durationSeconds" | "tempoMultiplier" | "pop" | "style" | "gridMode" | "categories" | "bands">;

const waveformGuide = "用户画的是全曲音乐波形包络。curve 是 [相对时间,振幅]，两值均为 0–1。按振幅安排音区、力度和起音疏密，峰值用重音或较高的旋律承接，低谷收轻、留白，未绘制处自然衔接。";

export function moodTempoMultiplier(value: number | undefined) {
  return value === undefined || !Number.isFinite(value) ? 1 : clamp(Math.round(value * 20) / 20, 1, maxMoodTempoMultiplier);
}

export function moodPrompt(draft: MoodInput, intent: string, instrument: string, retry = false, plan?: MoodScorePlan) {
  const curve = activeCurve(draft);
  const waveform = draft.drawMode === "waveform";
  const drawing = { ...(waveform ? { drawMode: draft.drawMode } : {}), curve: describeCurve(curve) };
  if (plan) {
    const total = plan.bars * 4;
    const path = moodCubics(curve);
    const round = (value: number) => +value.toFixed(3);
    const sections = plan.sections.map(section => ({
      ...section,
      moods: phraseState(plan.timeline, section.start / total, section.end / total, path)
        .sort((a, b) => (b.end - b.start) - (a.end - a.start)).slice(0, 12).sort((a, b) => a.start - b.start)
        .map(interval => ({ emotion: interval.category, startBeat: round(Math.max(section.start, interval.start * total)),
          endBeat: round(Math.min(section.end, interval.end * total)), from: round(interval.from), to: round(interval.to),
          low: round(interval.low), high: round(interval.high) })),
    }));
    return popPrompt(plan.pop) + (retry ? "上次回复无法排谱。逐一补齐 sections 中的 id，返回完整 JSON。\n" : "") +
      `为${waveform ? "手绘波形" : "状态速写"}创作可手弹、可演唱的原创中文流行主旋律。输入 sections 给出实际段落、绝对拍位和这段旋律需要表达的状态。按每个 id 写一个可以重复和发展的乐句，副歌回归同一个主题，按本次状态写变奏。
每段的起伏以 moods 的绝对拍位为准。主歌保留呼吸，重要转折前收束，状态峰值承载全曲最有力量的一句。不同作品要有可辨识的音域和节奏，避免重复默认模板。${waveform ? waveformGuide : "状态名称决定表达方向。curve 是 [相对时间,起伏]，两值均为 0–1。没有 emotion 的区间按走势、峰谷、场景和描述处理，未绘制的部分顺接上下文。根据各段调整音区、节奏疏密、时值、留白和力度。短暂跨区可用重音或转折表现。"}保留统一调性和可辨认的主题。
节奏以传入的 bpm 为准。groove 为 pop 时，用四拍流行乐的反拍、八分音符和长短对比。主歌每两小节约 9–11 个起音，副歌约 9–10 个，句头可从半拍进入，副歌重音要有辨识度。保留句尾长音和换气。groove 为 soft 时留更多空间，每两小节约 8–9 个起音，尾音延长半拍。
仅返回 {"key":"C 大调","interpretation":"一句中文音乐解读","sections":[{"id":"section-1","notes":[[0,60,1,0.55]]}]}，为输入中每个 id 返回且只返回一个段落。示例仅展示格式。每个音符为 [相对拍位,MIDI 音高,时值,力度]。拍位从该乐句的 0 起算，第一小节有音，拍位与时值为 ${plan.grid} 的倍数，允许弱起，风格为 ${plan.style}，且总和不超过 min(16,段落拍数)。主歌和副歌有四小节时，后两小节继续写回应句。音高 ${handPlayLow}–${handPlayHigh}，力度 (0,1]，单声部。
` + JSON.stringify({ sections, bpm: plan.bpm, ...drawing, scene: draft.scene.trim(),
        intent: intent.trim(), durationSeconds: draft.durationSeconds, instrument, groove: plan.groove, ...(retry ? { retry: true } : {}) });
  }
  const opening = retry ? "上次输出是无法读取的音符片段。重新写五段完整乐句，直接从 JSON 左花括号开始。\n" : "";
  return popPrompt(profileFor(draft,intent)) + opening + `为状态速写写原创中文流行歌曲的可手弹主旋律。采用四拍、短句、两小节问答、留白和主题回归的手弹谱写法。应用按 durationSeconds 安排主歌、副歌和总时长，你只写五个独立的 4/4 拍乐句模板。每段拍位单独从 0 起算，直接返回一个完整、闭合的 JSON 对象。
输出结构示例：{"sections":[{"role":"intro","notes":[[0,60,1,0.55]]},{"role":"verse","notes":[[0,62,1,0.62]]},{"role":"chorus","notes":[[0,67,1.5,0.78]]},{"role":"bridge","notes":[[0,65,2,0.62]]},{"role":"outro","notes":[[0,60,2,0.5]]}],"bpm":92,"key":"C 大调","interpretation":"一句中文描述音乐如何发展"}。示例只展示数据形状，创作时重新设计音符。
前奏、桥段和尾奏每段写 ${retry ? "4–8" : "6–10"} 个音符。主歌每两小节写 5–7 个起音，副歌每两小节写 6–8 个起音，让一句完整中文能唱进去。主歌和副歌第 8 拍以后继续写回应句，句尾保留能拖唱的长音或换气。每段最多四小节，第一小节有音符。每个音符为 [拍位,MIDI 音高,时值,力度]。每拍最多两个单音，拍位和时值均为 0.5 的倍数，拍位不小于 0、时值大于 0，二者之和不超过 16。音高为 ${handPlayLow}–${handPlayHigh} 的整数，力度大于 0 且不超过 1，bpm 为 30–260。
根据 intent、scene 和 instrument 设计连贯旋律。优先用普通大小调、级进和重复节奏，句尾留出换气。${waveform ? waveformGuide : "curve 是 [相对进程,状态强度]，两值均为 0–1。"}curve 为空时，根据场景和创作描述安排旋律和状态起伏。主歌提出动机，副歌第一小节写易记、可反复唱的独立核心旋律，副歌在音区、节奏或音程上与主歌明显区分。桥段换一种走向，尾奏落在调内稳定音。
` + JSON.stringify({ ...drawing, scene: draft.scene.trim(), intent: intent.trim(),
    durationSeconds: draft.durationSeconds, instrument, ...(retry ? { retry: true } : {}) });
}

type PhraseNote = Omit<Note, "id" | "track">;
export class MoodResponseError extends Error {}
function phraseNotes(section: unknown): PhraseNote[] {
  const rows = (section as { notes?: unknown } | null)?.notes;
  if (!Array.isArray(rows) || !rows.length || rows.length > 64)
    throw new MoodResponseError("模型返回的乐句为空或过长。");
  const notes = rows.map(row => {
    if (!Array.isArray(row) || row.length !== 4 || !row.every(Number.isFinite))
      throw new MoodResponseError("模型返回的乐句音符格式有误。");
    const [beat, pitch, length, velocity] = row as number[];
    if (beat < 0 || !Number.isInteger(beat / grid) ||
        length < grid || !Number.isInteger(length / grid) || beat + length > phraseBeats ||
        !Number.isInteger(pitch) || pitch < 36 || pitch > 96 || velocity <= 0 || velocity > 1)
      throw new MoodResponseError("模型返回的音符超出拍位、音域或力度范围。");
    return { beat, pitch, length, velocity };
  });
  if (!notes.some(note => note.beat < 4))
    throw new MoodResponseError("模型返回的乐句缺少第一小节音符。");
  return notes;
}

function arrangement(bars: number) {
  const form: SectionRole[] = bars >= 24
    ? ["intro", "verse", "chorus", "verse", "chorus", "bridge", "chorus", "outro"]
    : bars >= 8 ? ["verse", "chorus", "verse", "chorus", "outro"]
    : bars >= 4 ? ["verse", "chorus", "verse", "chorus"]
    : bars >= 2 ? ["verse", "chorus"] : ["chorus"];
  const weights = form.map(role => role === "verse" || role === "chorus" ? 2 : 1);
  const weightTotal = weights.reduce((total, weight) => total + weight, 0);
  const unit = bars >= form.length * 4 ? 4 : bars >= form.length * 2 ? 2 : 1;
  const additional = Math.floor(bars / unit) - form.length;
  let weightSoFar = 0;
  return form.map((role, index) => {
    const preceding = Math.round(additional * weightSoFar / weightTotal);
    weightSoFar += weights[index];
    const expansion = Math.round(additional * weightSoFar / weightTotal) - preceding;
    const finalBars = index === form.length - 1 ? bars % unit : 0;
    return { role, beats: ((1 + expansion) * unit + finalBars) * 4 };
  });
}

const requestedBpm = (text:string) => /(?:^|[^0-9])([0-9]{2,3}(?:\.[0-9]+)?)\s*bpm\b/i.exec(text)?.[1];
function scoreMeter(draft: MoodInput, tempo: number, exact = false) {
  const duration = draft.durationSeconds;
  if (!Number.isInteger(duration) || duration < 1 || duration > maxMoodDuration)
    throw Error("生成时长须在 1 秒至 10 分钟内。");
  if (exact) {
    const bpm=clamp(tempo*moodTempoMultiplier(draft.tempoMultiplier),30,260);
    return {bars:duration*bpm/240,bpm};
  }
  const bars = clamp(Math.round(duration * tempo * moodTempoMultiplier(draft.tempoMultiplier) / 240),
    Math.ceil(duration * 30 / 240), Math.floor(duration * 260 / 240));
  return { bars, bpm: bars * 240 / duration };
}

function moodTempo(draft: MoodInput, intent: string, bright: boolean) {
  const curve = activeCurve(draft);
  // Weight the envelope by time so a dense cluster of pencil points cannot set the tempo.
  const intensity = draft.drawMode === "waveform"
    ? curve.slice(1).reduce((v, p, i) => v + (p.x - curve[i].x) * (p.y + curve[i].y - 1) / 2, .5)
    : curve.length ? curve.reduce((sum, point) => sum + point.y, 0) / curve.length : .5;
  const specified = Number(requestedBpm(intent));
  const slow = /慢歌|慢节奏|慢一点|稍慢|放慢|舒缓/u.test(intent);
  const estimate = !slow && draft.style === "dance" ? 124 + intensity * 8 : !slow && draft.style === "ballad" ? 88 + intensity * 8 : slow ? 86 + intensity * 16 : 108 + intensity * 16 + (bright ? 8 : 0);
  const profile = profileFor(draft, intent);
  const target = profile && !slow ? estimate + (profile.bpm - estimate) * profile.strength / 100 : estimate;
  return clamp(specified || Math.round(target), 30, 260);
}

const brightMood = /欢快|明亮|轻快|希望|开心|晴|热闹|大调/u;

export function previewMoodBpm(draft: MoodInput, intent: string) {
  const tempo = moodTempo(draft, intent, brightMood.test(draft.scene + " " + intent));
  return Number.isInteger(draft.durationSeconds) && draft.durationSeconds >= 1 && draft.durationSeconds <= maxMoodDuration
    ? scoreMeter(draft, tempo, !!requestedBpm(intent)).bpm : clamp(tempo * moodTempoMultiplier(draft.tempoMultiplier), 30, 260);
}

export function planMoodScore(draft: MoodInput, intent: string) {
  const tempo = moodTempo(draft, intent, brightMood.test(draft.scene + " " + intent));
  const meter = scoreMeter(draft, tempo, !!requestedBpm(intent));
  let start = 0;
  const sections = arrangement(meter.bars).map(({ role, beats }, index) => {
    const end = start + beats;
    const section = { id: "section-" + (index + 1), role, start, end };
    start = end;
    return section;
  });
  const reference = profileFor(draft, intent);
  return { ...meter, pop: reference, fixedBpm: !!requestedBpm(intent), sections, timeline: moodTimeline(draft), style: draft.style ?? reference?.style ?? "pop", grid: draft.gridMode === "practice" ? .5 : .25, groove: (draft.style ? draft.style !== "ballad" : tempo * moodTempoMultiplier(draft.tempoMultiplier) >= 102) ? "pop" : "soft" };
}

type MoodScorePlan = ReturnType<typeof planMoodScore>;

function melodySignature(notes: PhraseNote[]) {
  const melody = new Map<number, number>();
  for (const { beat, pitch } of notes) melody.set(beat, Math.max(pitch, melody.get(beat) ?? 0));
  return JSON.stringify([...melody].sort(([a], [b]) => a - b));
}

function handPlayable(phrase: PhraseNote[], preserveRegister = false, unit = .5) {
  const onsets = new Map<number, PhraseNote>();
  for (const note of phrase) {
    const beat = Math.min(phraseBeats - unit, Math.round(note.beat / unit) * unit);
    if (note.pitch > (onsets.get(beat)?.pitch ?? 0)) onsets.set(beat, { ...note, beat });
  }
  const notes = [...onsets.values()].sort((a, b) => a.beat - b.beat);
  let previous = 65;
  return notes.map((note, index) => {
    const matching = Array.from({ length: handPlayHigh - handPlayLow + 1 }, (_, i) => i + handPlayLow)
      .filter(pitch => pitch % 12 === note.pitch % 12);
    const target = preserveRegister ? note.pitch : previous;
    const pitch = matching.reduce((a, b) => Math.abs(a - target) <= Math.abs(b - target) ? a : b);
    previous = pitch;
    const length = Math.min(Math.max(unit, Math.round(note.length / unit) * unit),
      (notes[index + 1]?.beat ?? phraseBeats) - note.beat);
    return { ...note, pitch, length };
  });
}

function keyPitchClasses(key: string) {
  const match = /^([A-G][#b♯♭]?)\s*(大调|小调|major|minor)$/i.exec(key);
  if (!match) return new Set<number>();
  const tonic = pitchOf(match[1][0].toUpperCase() + match[1].slice(1).replace("♯", "#").replace("♭", "b") + "4");
  const intervals = /小调|minor/i.test(match[2]) ? minorScale : majorScale;
  return new Set(intervals.map(interval => (tonic + interval) % 12));
}

// Apply after key changes and pop variations so the audible melody follows the
// drawing even when a model returns an identical motif for every section.
export function followWaveform(notes: Note[], beats: number, path: ReturnType<typeof moodCubics>, key: string, unit: number, cadence?: Note) {
  const scale = keyPitchClasses(key.replace(/^([A-G][#b♯♭]?)(m?)$/i, (_, root, minor) => root + (minor ? " 小调" : " 大调")));
  const pitches = Array.from({ length: handPlayHigh - handPlayLow + 1 }, (_, i) => handPlayLow + i)
    .filter(p => !scale.size || scale.has(p % 12));
  for (const [index, note] of notes.entries()) {
    const level = curveHeight(path, note.beat / beats);
    if (level === undefined) continue;
    // Retain some of the written contour and accents within the target register.
    const target = 59 + level * 13 + (note.pitch - 65) * .35;
    const allowed = note === cadence ? pitches.filter(p => p % 12 === note.pitch % 12) : pitches;
    if (allowed.length) note.pitch = allowed.reduce((a, b) => Math.abs(b - target) < Math.abs(a - target) ? b : a);
    note.velocity = clamp(.14 + .72 * level + .24 * (note.velocity - .5), .03, 1);
    const room = (notes[index + 1]?.beat ?? beats) - note.beat;
    const written = Math.max(unit, Math.round(note.length / (note.instrumentGate ?? 1) / unit) * unit);
    const release = level < .3 && written >= 1 && note !== cadence ? .5 : 0;
    note.length = Math.min(room, written - release);
    delete note.instrumentGate;
  }
}

function addSungOnsets(template: PhraseNote[], span: number, role: "verse" | "chorus", scale: Set<number>, pop: boolean,
  target?: number, waveAt?: (beat: number) => number | undefined) {
  const result: PhraseNote[] = [];
  for (let start = 0; start < span; start += 8) {
    const end = Math.min(span, start + 8);
    const phrase = template.filter(note => note.beat >= start && note.beat < end)
      .map(note => ({ ...note, length: Math.min(note.length, span - note.beat) }));
    const last = phrase.at(-1);
    const ending = last ? Math.max(last.beat + last.length, end - 0.5) : end;
    let goal = end - start >= 8 ? target ?? (role === "chorus" ? (pop ? 9 : 6) : (pop ? 7 : 5)) : (pop ? 4 : 3);
    if (waveAt) {
      const levels = Array.from({ length: 8 }, (_, i) => waveAt(start + (i + .5) * (end - start) / 8));
      if (levels.every(level => level !== undefined)) {
        const mean = levels.reduce((sum, level) => sum + level, 0) / levels.length;
        goal = Math.max(2, Math.round((6 + mean * 6) * (end - start) / 8));
        // In a quiet phrase, thin busy model templates first at weak offbeats.
        const weight = (i: number) => (waveAt(phrase[i].beat) ?? 1) + (phrase[i].beat % 2 === 0 ? .3 : 0)
          + .15 * (phrase[i + 1].beat - phrase[i - 1].beat);
        while (phrase.length > goal) {
          let weak = 1;
          for (let i = 2; i < phrase.length - 1; i++) if (weight(i) < weight(weak)) weak = i;
          phrase.splice(weak, 1);
        }
      }
    }
    const previousPhrase = result.at(-1);
    const pickupStart = Math.max(start + 0.5, (phrase[0]?.beat ?? start) - 2,
      previousPhrase ? previousPhrase.beat + previousPhrase.length : start);
    while (phrase.length && phrase.length < goal) {
      // Preserve the written attack and leave space for a held phrase ending.
      const spaces = phrase.map((note, index) => {
        const next = phrase[index + 1];
        const room = (next?.beat ?? Math.min(end, ending)) - note.beat - (next ? 0 : 1);
        return { index, room, next };
      }).filter(space => space.room >= 1)
        .sort((a, b) => Number(!!b.next) - Number(!!a.next) || b.room - a.room);
      const gap = spaces[0];
      if (!gap) {
        const first = phrase[0];
        const beat = first.beat - 1;
        if (beat < pickupStart) break;
        phrase.unshift({ beat, pitch: first.pitch, length: 0.5, velocity: first.velocity * 0.87 });
        continue;
      }
      const previous = phrase[gap.index];
      const beat = previous.beat + Math.floor(gap.room) / 2;
      const distance = (gap.next?.pitch ?? previous.pitch) - previous.pitch;
      const step = Math.sign(distance);
      const passing = [2, 1].map(size => previous.pitch + size * step)
        .find(pitch => Math.abs(pitch - previous.pitch) < Math.abs(distance) && scale.has(pitch % 12));
      const pitch = Math.abs(distance) <= 2 ? previous.pitch + distance : passing ?? previous.pitch;
      previous.length = Math.min(previous.length, beat - previous.beat);
      const length = gap.next ? Math.min(1, gap.next.beat - beat) : ending - beat;
      phrase.splice(gap.index + 1, 0, { beat, pitch, length, velocity: previous.velocity * 0.87 });
    }
    result.push(...phrase);
  }
  return result;
}

function arrangeScore(draft: MoodInput, track: string, tempo: number, key: string, interpretation: string,
  phrases: ReadonlyMap<string, PhraseNote[]>, plan?: MoodScorePlan, local = false) {
  const { bars, bpm } = plan ?? scoreMeter(draft, tempo);
  const timeline = plan?.timeline ?? moodTimeline(draft);
  const curve = activeCurve(draft);
  const cubics = moodCubics(curve);
  const waveform = draft.drawMode === "waveform";
  const scale = keyPitchClasses(key);
  const pop = plan?.groove === "pop" || !plan && local && bpm >= 102;
  const notes: Note[] = [];
  const sections: ScoreSection[] = [];
  let start = 0;
  const climax = plan?.sections.filter(s=>s.role==="chorus").at(-1)?.end;
  for (const { role, beats } of arrangement(bars)) {
    const end = start + beats;
    sections.push({ role, start, end });
    for (let offset = start; offset < end; offset += phraseBeats) {
      const repeat = (offset - start) / phraseBeats;
      const articulation = role === "verse" && repeat % 2 ? 0.85 : 1;
      const template = (plan && !local ? phrases.get(plan.sections[sections.length - 1].id) : phrases.get(role))!;
      const span = Math.min(phraseBeats, end - offset);
      const vocal = role === "verse" || role === "chorus";
      const target = (plan || local) && vocal
        ? clamp((role === "chorus" ? plan?.pop?.refrain : plan?.pop?.units) ?? 9, 9, 10)
          + (pop || role === "verse" ? 1 : 0)
        : undefined;
      const addAnswer = (pop || target) && span > 8 && !template.some(note => note.beat >= 8);
      const opening = addAnswer ? template.map(note => ({ ...note, length: Math.min(note.length, 8 - note.beat) })) : template;
      const developed = addAnswer ? opening.concat(opening.map(note => ({ ...note, beat: note.beat + 8,
        velocity: note.velocity * .93 }))) : template;
      const waveAt = waveform ? (beat: number) => curveHeight(cubics, (offset + beat) / (bars * 4)) : undefined;
      const phrase = role === "verse" || role === "chorus"
        ? addSungOnsets(developed, span, role, scale, pop, target, waveAt) : template;
      for (const note of phrase) {
        const beat = offset + note.beat;
        if (beat >= end) continue;
        const position = beat / (bars * 4);
        const intensity = waveform ? undefined : curveHeight(cubics, position);
        const dynamics = role === "chorus" && end === climax ? 1.1 : 1;
        const emotion = !waveform && (plan || local) && timeline.find(interval => interval.start <= position && interval.end > position)?.category;
        const light = emotion && /开心|兴奋|期待/u.test(emotion);
        const quiet = emotion && /伤心|低落|平静|思念/u.test(emotion);
        const tense = emotion && /焦虑|紧张/u.test(emotion);
        const release = emotion && /释然|放下/u.test(emotion);
        const count = note.beat % 4;
        const pulse = !pop ? 1 : count === 0 || count === 1 || count === 3 ? 1.12
          : count === .5 || count === 2.5 ? .88 : 1;
        const accent = dynamics * pulse * (role === "chorus" ? 1.08 : 1) * (light || tense ? 1.12 : quiet ? 0.8 : 1);
        const pitch = note.pitch;
        const shape = light ? 0.72 : tense ? 0.55 : quiet || release ? 1 : local && intensity !== undefined ? 1 - intensity * 0.22 : 1;
        const written = Math.min(note.length, end - beat);
        const length = Math.min(note.length * articulation * shape, end - beat);
        notes.push({ ...note, id: uid(), track, beat, pitch, length,
          ...(length < written ? { instrumentGate: length / written } : {}),
          velocity: clamp(note.velocity * accent, 0.01, 1),
        });
      }
    }
    start = end;
  }
  notes.sort((a, b) => a.beat - b.beat);
  key = applyRequestedKey(notes, key, plan?.pop);
  applyPop(notes, sections, key, plan?.pop ?? profileFor(draft));
  if (!waveform) followState(notes, bars * 4, curve);
  // Finish on one sustained tonic. Keep the final beat clear for the release.
  const outro = sections.at(-1);
  const hasCadence = outro?.role === "outro" && outro.end - outro.start >= 8;
  if (hasCadence) {
    const at = Math.floor(outro.end - 4);
    while (notes.at(-1) && notes.at(-1)!.beat >= at) notes.pop();
    const prev = notes.at(-1);
    if (prev) prev.length = Math.min(prev.length, at - prev.beat);
    const root = /^[A-G][#b♯♭]?/i.exec(key)?.[0] ?? "C";
    const pitch = pitchOf(root[0].toUpperCase() + root.slice(1).replace("♯","#").replace("♭","b") + "4");
    notes.push({ id: uid(), track, beat: at, pitch: pitch > 66 ? pitch - 12 : pitch,
      length: outro.end - at - 1, velocity: .5 });
  }
  if (waveform) followWaveform(notes, bars * 4, cubics, key, plan?.grid ?? .5, hasCadence ? notes.at(-1) : undefined);
  return { bars, bpm, key, notes, interpretation, sections };
}

export function parseMoodScore(raw: string, draft: MoodInput, track: string, plan?: MoodScorePlan) {
  const result = parseModelResult(raw, "sections");
  if (plan) {
    if (result.sections.length !== plan.sections.length ||
        typeof result.key !== "string" || !result.key.trim() || result.key.length > 32 ||
        typeof result.interpretation !== "string" || !result.interpretation.trim() || result.interpretation.length > 160)
      throw new MoodResponseError("模型返回的段落、调性或解读有误。");
    const phrases = new Map(plan.sections.map(section => {
      const notes = handPlayable(phraseNotes(result.sections.find((item: { id?: string } | null) => item?.id === section.id)), true, plan.grid)
        .filter(note => note.beat < section.end - section.start);
      if (!notes.length) throw new MoodResponseError("模型返回的乐句超出段落拍位。");
      return [section.id, notes] as const;
    }));
    return arrangeScore(draft, track, plan.bpm, result.key.trim(), result.interpretation.trim(), phrases, plan);
  }
  if (result.sections.length !== sectionRoles.length ||
      !Number.isFinite(result.bpm) || result.bpm < 30 || result.bpm > 260 ||
      typeof result.key !== "string" || !result.key.trim() || result.key.length > 32 ||
      typeof result.interpretation !== "string" || !result.interpretation.trim() || result.interpretation.length > 160)
    throw new MoodResponseError("模型返回的段落、速度、调性或解读有误。");
  const phrases = new Map(sectionRoles.map(role => [
    role, handPlayable(phraseNotes(result.sections.find((section: { role?: string } | null) => section?.role === role))),
  ]));
  if (["verse", "chorus"].some(role => {
    const melody = phrases.get(role as SectionRole)!;
    return melody.length < 4 || !melody.some(note => note.beat >= 8);
  })) throw new MoodResponseError("主歌或副歌缺少回应的乐句。");
  const opening = (role: SectionRole) => melodySignature(phrases.get(role)!.filter(note => note.beat < 4));
  if (opening("verse") === opening("chorus"))
    throw new MoodResponseError("主歌和副歌缺少不同的开头。");
  return arrangeScore(draft, track, result.bpm, result.key.trim(), result.interpretation.trim(), phrases);
}

export function composeMoodScore(draft: MoodInput, track: string, intent: string, plan?: MoodScorePlan) {
  plan ??= planMoodScore(draft, intent);
  const request = draft.scene + " " + intent;
  const bright = brightMood.test(request);
  const tempo = moodTempo(draft, intent, bright);
  const pop = plan?.groove === "pop" || !plan && tempo * moodTempoMultiplier(draft.tempoMultiplier) >= 102;
  const root = bright ? 60 : 57;
  const scale = [...(bright ? majorScale : minorScale), 12, 14];
  const motifs: Record<SectionRole, number[]> = {
    intro: [0, 2, 4, 2, 1, 2, 1, 0],
    verse: [0, 1, 2, 4, 3, 2, 1, 2, 4, 3, 2, 1],
    chorus: [4, 5, 7, 5, 4, 2, 4, 5, 8, 7, 5, 4],
    bridge: [5, 3, 2, 1, 2, 3, 4, 5],
    outro: [4, 2, 1, 2, 3, 2, 1, 0],
  };
  const rhythms: Record<SectionRole, number[]> = {
    intro: [0, 2, 4, 6, 8, 10, 12, 14],
    verse: pop ? [0, .5, 1.5, 3, 4.5, 6, 8, 8.5, 10, 11.5, 12.5, 14] : [0, 1, 2, 4, 5.5, 7, 8, 9, 10, 12, 13.5, 14.5],
    chorus: pop ? [0, .5, 1.5, 3, 4, 5.5, 8, 8.5, 9.5, 11, 12, 13.5] : [0, 1.5, 2.5, 4, 5, 6, 8, 9.5, 10.5, 12, 13, 14],
    bridge: [0, 1.5, 3, 5, 8, 9.5, 11, 13],
    outro: [0, 1.5, 3, 5, 8, 10, 12, 14],
  };
  if (draft.style === "dance" && pop) {
    rhythms.verse = [.5, 1, 1.75, 3, 4.5, 6.75, 8.5, 9, 9.75, 11, 12.5, 14.75];
    rhythms.chorus = [0, .75, 1.5, 2.75, 4, 5.5, 8, 8.75, 9.5, 10.75, 12, 13.5];
  } else if (pop && draft.gridMode === "production") {
    rhythms.verse = [.5, 1, 1.75, 3, 4.5, 6, 8.5, 9, 9.75, 11.5, 12.5, 14];
  }
  if (plan?.pop && plan.pop.strength >= 50 && plan.pop.attacks >= 8) {
    rhythms.chorus = [0, .5, 1.5, 2, 3, 4, 4.5, 5.5, 6, 8, 8.5, 9.5, 10, 11, 12, 12.5, 13.5, 14];
    motifs.chorus = [4,4,5,7,5,4,2,4,5,4,4,5,7,5,4,2,1,0];
  }
  if (draft.gridMode === "practice") for (const role of sectionRoles) rhythms[role] = rhythms[role].map(n => Math.round(n * 2) / 2);
  const phrases = new Map(sectionRoles.map(role => [role, motifs[role].map((degree, index) => {
    const beat = rhythms[role][index];
    const gap = (rhythms[role][index + 1] ?? phraseBeats) - beat;
    return { beat, pitch: root + scale[degree], length: gap > 1 && index % 3 === 2 ? gap - 0.5 : gap,
      velocity: role === "chorus" ? 0.76 : 0.63 };
  })]));
  return arrangeScore(draft, track, tempo, bright ? "C 大调" : "A 小调",
    draft.drawMode === "waveform" ? "旋律跟随手绘波形起伏，波峰唱得更高、更密，低谷放轻并留出呼吸。" :
      bright ? "主歌以短句铺陈，副歌抬高音区并回归同一旋律。" : "主歌从低处展开，副歌用上行主题回应，尾奏回落到主音。", phrases, plan ?? planMoodScore(draft,intent), true);
}
