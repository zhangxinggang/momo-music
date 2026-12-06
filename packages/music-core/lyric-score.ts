import { clamp, lyricUnits, LyricResponseError, parseModelResult, uid, type MoodDraft, type Note, type ScoreSection, type Word } from "@momo/music-core";
import { applyRequestedKey, applyPop, popPrompt } from "@momo/music-core/pop";
import { activeCurve, curveHeight, moodCubics, phraseState, followState } from "@momo/music-core/mood-curve";
import { followWaveform, handPlayHigh, handPlayLow, planMoodScore } from "@momo/music-core/mood";

import { lyricCraft, lyricForm, writingGuides } from "#lyric-craft";
import { lyricReview } from "#lyric-review";
export { lyricCraft } from "#lyric-craft";

function lyricStanzas(text: string) {
  return text.trim().split(/\r?\n\s*\r?\n/u).map(stanza => stanza.split(/\r?\n/u)
    .map(line => line.trim()).filter(line => lyricUnits(line).length)).filter(stanza => stanza.length);
}

export function tidyLyricDraft(text: string) {
  return lyricStanzas(text).map(stanza => stanza.join("\n")).join("\n\n");
}

export function polishLyricPrompt(draft: string, intent: string, scene: string, cantonese=false) {
  const stanzas = lyricStanzas(draft);
  const openings = stanzas.map(stanza => stanza[0].replace(/[\p{P}\s]/gu, ""));
  const review = lyricReview(stanzas.flatMap((stanza,i) => {
    const repeated = openings[i].length >= 4 && openings.indexOf(openings[i]) !== openings.lastIndexOf(openings[i]);
    const role = repeated || /^\s*[【\[]?(?:副歌|chorus)/i.test(stanza[0]) ? "chorus" : "verse";
    return stanza.map((text,j) => ({ text, id: (i+1)+"段"+(j+1)+"行", section: i+1, role }));
  }), intent, cantonese);
  return `参考 craft 和 review 润色用户的${cantonese?"粤语歌词草稿，检查自然粤语语序和粤语韵脚":"歌词草稿"}，保留叙述视角、主题和关键事实。根据 intent 改善场景转场、状态推进与可唱性。允许空行分段。只返回完整 JSON {"lines":["一行歌词","","下一段歌词"]}。文字原创，避免引用现有歌词。\n`
    + JSON.stringify({ mode: "polish-lyrics", intent, scene, draft, craft: lyricCraft, guides: writingGuides(intent+" "+scene, true), formGuide: lyricForm(intent+" "+scene), review });
}

export function parsePolishedLyrics(reply: string) {
  const result = parseModelResult(reply, "lines");
  if (!Array.isArray(result.lines) || result.lines.some((line: unknown) => typeof line !== "string" || /\r|\n/u.test(line)))
    throw new LyricResponseError("模型返回的歌词格式有误。");
  const text = tidyLyricDraft(result.lines.join("\n"));
  if (!text || text.length > 2400) throw new LyricResponseError("模型返回的歌词太长或为空。");
  return text;
}

export function planLyricScore(draft: MoodDraft, text: string, intent: string) {
  const stanzas = lyricStanzas(text);
  const lines = stanzas.flatMap((stanza, section) => stanza.map(line => ({ line, units: lyricUnits(line), section })));
  if (!lines.length) throw Error("请先填写歌词草稿。");
  if (lines.length > 40 || lines.reduce((sum, line) => sum + line.units.length, 0) > 400)
    throw Error("一次最多可为 40 行、400 个歌词单位作曲。");
  const reference = planMoodScore(draft, intent);
  const minimum = lines.map(({ units }) => Math.ceil((units.length + 1) / 8) * 8);
  const minimumBeats = minimum.reduce((sum, ticks) => sum + ticks, 0) / 2;
  const maxBars = Math.floor(draft.durationSeconds * 260 / 240);
  if(reference.fixedBpm && minimumBeats>reference.bars*4+1e-8) throw Error("指定的速度和时长容纳不了这些歌词，请延长时长或减少歌词。");
  const bars = reference.fixedBpm ? reference.bars : Math.max(reference.bars, Math.ceil(minimumBeats / 4));
  if (!reference.fixedBpm && bars > maxBars) throw Error("当前曲谱时长容纳不了这些歌词。请增加时长或减少歌词。");
  const bpm = bars * 240 / draft.durationSeconds;
  const totalTicks = Math.floor(bars * 8 + 1e-8);
  const remaining = totalTicks - minimumBeats * 2;
  const timeline = reference.timeline;
  const curve = activeCurve(draft);
  const path = moodCubics(curve);
  const sections: ScoreSection[] = [];
  // The closing refrain often changes the last line but keeps its hook.
  const stanzaKeys = stanzas.map(stanza => {
    const hook = stanza[0].replace(/[\p{P}\s]/gu, "");
    return hook.length >= 4 ? hook : stanza.join("\n");
  });
  // A returning refrain can also be the last stanza (A B A' B).
  // A one-line teaser in the intro should not hide a later repeated chorus.
  const refrains = new Set(stanzaKeys.filter((key, i) => i > 0 && stanzaKeys.indexOf(key,1) < i));
  const evenLineTicks = totalTicks / lines.length;
  const equalPhrases = Number.isInteger(evenLineTicks) && minimum.every(ticks => ticks <= evenLineTicks);
  let start = 0;
  const phrases = lines.map(({ line, units, section }, index) => {
    const length = equalPhrases ? evenLineTicks : minimum[index] + Math.floor((index + 1) * remaining / lines.length) - Math.floor(index * remaining / lines.length);
    const last = sections.at(-1);
    const teaser = section === 0 && stanzas[0].length === 1 && refrains.has(stanzaKeys[0]);
    const role = teaser ? "intro" : refrains.size ? (section > 0 && refrains.has(stanzaKeys[section]) ? "chorus" : "verse") :
      section === 0 ? "verse" : section === stanzas.length - 1 && stanzas.length > 2 ? "outro" : "chorus";
    const end = (start + length) / 2;
    if (index && lines[index - 1].section === section) last!.end = end;
    else sections.push({ role, start: start / 2, end });
    const moods = phraseState(timeline, start / totalTicks, (start + length) / totalTicks, path)
      .slice(0, 8).map(part => ({ emotion: part.category, from: +part.from.toFixed(2), to: +part.to.toFixed(2),
        ...(draft.drawMode === "waveform" ? { startBeat: +((part.start * totalTicks - start) / 2).toFixed(2),
          endBeat: +((part.end * totalTicks - start) / 2).toFixed(2) } : {}) }));
    const phrase = { id: index + 1, line, units, start: start / 2, beats: length / 2, role, moods };
    start += length;
    return phrase;
  });
  return { bars, bpm, phrases, sections, timeline, curve, drawMode: draft.drawMode, pop: reference.pop, style: reference.style, grid: reference.grid, groove: reference.groove };
}

type LyricScorePlan = ReturnType<typeof planLyricScore>;
type Attack = [number, number, number, number];

export function lyricScorePrompt(plan: LyricScorePlan, scene: string, intent: string) {
  const waveGuide = plan.drawMode === "waveform" ? "moods 是手绘波形，startBeat 到 endBeat 为句内拍位，from 到 to 为振幅（0–1）。波峰抬高音区、加重、紧凑，波谷降低音区、放轻、留白，保留每个原词起音。\n" : "";
  return popPrompt(plan.pop) + waveGuide + `为用户的现成歌词谱写可手弹的原创主旋律。每个 phrases 项对应固定的歌词行。对每个歌词单位写一个起音，保持顺序和自然重音。句内连贯，意象词可延长，句尾留换气，段间可以用留白过渡。groove 为 pop 时用短的八分音符与较长的重音形成节奏，用反拍引出副歌。根据场景、状态和段落选择旋律走向，并保留全曲动机。
返回 {"key":"C 大调","interpretation":"一句中文解读","phrases":[{"id":1,"notes":[[0,60,1,0.7]]}]}。每项音符是 [句内拍位,MIDI音高,时值,力度]，${plan.grid}拍网格，单声部，首音可在前一拍内弱起，${plan.style}风格；音符数量等于 units，音高55–76，力度大于0且不超过1，不能跨出该句的 beats。
` + JSON.stringify({ mode: "lyric-score", drawMode: plan.drawMode, intent, scene, bpm: plan.bpm, groove: plan.groove, phrases: plan.phrases.map(({ id, line, units, beats, role, moods }) =>
    ({ id, line, units: units.length, beats, role, moods })) });
}

function buildScore(plan: LyricScorePlan, track: string, key: string, interpretation: string, attacks: Attack[][]) {
  const notes: Note[] = [], words: Word[] = [];
  const path = plan.drawMode === "waveform" ? moodCubics(plan.curve) : [];
  plan.phrases.forEach((phrase, index) => {
    const line = attacks[index].map((attack): Attack => [...attack]);
    const waveAt = (beat: number) => curveHeight(path, (phrase.start + beat) / (plan.bars * 4));
    // With fixed syllable counts, borrow time between adjacent attacks instead
    // of adding/removing notes. Keep the phrase boundary and first onset fixed.
    if (path.length) {
      for (let i = 1; i < line.length; i++) {
        const [beat, pitch, length, velocity] = line[i];
        const prior = line[i - 1];
        const level = waveAt(beat);
        if (level === undefined) continue;
        const shift = level > .7 && prior[2] >= .5 + plan.grid ? -plan.grid :
          level < .3 && length >= .5 + plan.grid ? plan.grid : 0;
        prior[2] += shift;
        line[i] = [beat + shift, pitch, length - shift, velocity];
      }
    }
    const [tailBeat, tailPitch, tailLength, tailVelocity] = line.at(-1)!;
    const unused = phrase.beats - tailBeat - tailLength;
    // A short last syllable followed by two empty beats tends to swallow the
    // cadence. Sustain it for the resolution and retain at least a beat of air.
    if (tailLength <= 1 && unused >= 2 && unused <= 4)
      line[line.length - 1] = [tailBeat, tailPitch, tailLength + Math.min(1, unused - 1), tailVelocity];
    line.forEach(([beat, pitch, length, velocity], unit) => {
      const id = uid();
      notes.push({ id, track, beat: phrase.start + beat, pitch, length, velocity });
      words.push({ notes: [id], text: phrase.units[unit] + (unit === phrase.units.length - 1 && index !== plan.phrases.length - 1 ? "\n" : "") });
    });
    const [beat, pitch, length] = line.at(-1)!;
    const available = phrase.beats - beat - length;
    if (available >= 8) {
      // Echo the just-sung phrase on the instrument during long stretches of
      // free time in the requested duration, leaving the lyric anchors intact.
      const motif = line.slice(-4).map(attack => attack[1]);
      let step = 0;
      for (let at = beat + length + 2; at + 3 <= phrase.beats;) {
        notes.push({ id: uid(), track, beat: phrase.start + at,
          pitch: motif[step++ % motif.length] ?? pitch, length: 1, velocity: .46 });
        const level = waveAt(at) ?? .5;
        at += level < .3 ? 2 : level > .7 ? 1 : 1.5;
      }
    }
  });
  key = applyRequestedKey(notes,key,plan.pop);
  applyPop(notes, plan.sections, key, plan.pop);
  if (plan.drawMode === "waveform") followWaveform(notes, plan.bars * 4, path, key, plan.grid);
  else followState(notes,plan.bars*4,plan.curve);
  return { bars: plan.bars, bpm: plan.bpm, key, interpretation, notes, words, sections: plan.sections };
}

export function parseLyricScore(reply: string, plan: LyricScorePlan, track: string) {
  const result = parseModelResult(reply, "phrases");
  if (!Array.isArray(result.phrases) || result.phrases.length !== plan.phrases.length ||
      typeof result.key !== "string" || !result.key.trim() || result.key.length > 32 ||
      typeof result.interpretation !== "string" || result.interpretation.length > 200)
    throw new LyricResponseError("曲谱缺少与歌词对应的乐句。");
  const attacks = plan.phrases.map(phrase => {
    const rows = result.phrases.find((row: { id?: number } | null) => row?.id === phrase.id)?.notes;
    if (!Array.isArray(rows) || rows.length !== phrase.units.length) throw new LyricResponseError("音符数量与歌词不一致。");
    let end = 0;
    return rows.map((row: unknown, index: number) => {
      if (!Array.isArray(row) || row.length !== 4 || !row.every(Number.isFinite)) throw new LyricResponseError("音符格式有误。");
      const [beat, pitch, length, velocity] = row;
      if ((!index && beat >= 1) || beat < end || length < plan.grid || beat + length > phrase.beats ||
        !Number.isInteger(beat / plan.grid) || !Number.isInteger(length / plan.grid) || !Number.isInteger(pitch) ||
        pitch < handPlayLow || pitch > handPlayHigh || velocity <= 0 || velocity > 1)
        throw new LyricResponseError("音符时间或音高超出乐句范围。");
      end = beat + length;
      return row as Attack;
    });
  });
  return buildScore(plan, track, result.key.trim(), result.interpretation, attacks);
}

function lyricSeed(text: string) {
  let hash = 5381;
  for (const char of text) hash = (Math.imul(hash, 33) ^ char.charCodeAt(0)) >>> 0;
  return hash;
}

const contours = [
  [0, 0, 2, 3, 2, 1, 0, 1], [2, 1, 0, 2, 1, 3, 2, 1],
  [0, 2, 1, 1, 3, 2, 0, 1], [1, 2, 3, 1, 0, 1, 2, 0],
  [2, 2, 1, 0, 1, 3, 2, 0], [0, 1, 3, 2, 2, 0, 1, 0],
];

export function composeLyricScore(plan: LyricScorePlan, track: string) {
  const scale = [60, 62, 64, 65, 67, 69, 71, 72, 74];
  const songSeed = lyricSeed(plan.phrases.map(phrase => phrase.line).join("\n")) + (plan.pop?.seed ?? 0);
  return buildScore(plan, track, "C 大调", plan.drawMode === "waveform" ?
    "保留原词分句，音区和力度随手绘波形起伏，波峰唱得紧凑，波谷留出呼吸。" : "旋律随歌词分句，重字延长，句尾落稳并留出换气。",
    plan.phrases.map(phrase => {
      const { units, beats, role } = phrase;
      const lineSeed = lyricSeed(phrase.line);
      const hook = plan.groove === "pop" && role === "chorus" && plan.sections.some(s=>s.start===phrase.start);
      const contour = hook ? [1, 1, 4, 3, 1, 2, 3, 2] : contours[(songSeed + lineSeed) % contours.length];
      const pulse = plan.groove === "pop" ? [1, 2, 1, 3, 2, 2] : [2, 3, 2, 4, 3, 3];
      const shape = [0];
      for (let index = 0; index < units.length; index++) shape.push(shape[index] + (index === units.length - 1 ? 5 : pulse[(lineSeed + index) % pulse.length]));
      const available = 2 * beats - 1 - units.length;
      const stretch = Math.min(1, available / Math.max(1, shape.at(-1)! - units.length));
      const at = (index: number) => index + Math.floor((shape[index] - index) * stretch);
      return units.map((unit, index) => {
        const last = index === units.length - 1;
        const shift = (i: number) => i >= units.length ? 0 : plan.groove === "soft" ? 0 :
          i === 0 && role === "verse" ? (at(1) > 1 ? .5 : plan.grid === .25 ? .25 : 0) : i % 4 === (plan.style === "dance" ? 1 : 2) && plan.grid === .25 ? .25 : 0;
        const start = at(index) / 2 + shift(index), end = at(index + 1) / 2 + shift(index + 1);
        const rise = hook ? 4 : role === "chorus" ? 3 : 1;
        const degree = last ? (hook ? 7 : role === "chorus" ? [2, 4][lineSeed % 2] : [0, 2][lineSeed % 2]) :
          rise + contour[index % contour.length];
        const pause = !last && /[，。！？；,.!?;]/u.test(unit) && end - start > .75 ? .5 : 0;
        return [start, scale[degree], end - start - pause, clamp(.57 + degree * .034, 0, 1)] as Attack;
      });
    }));
}
