import { alignLyricLines, lyricUnits, LyricResponseError, parseModelResult, type MoodInterval, type Note, type ScoreSection, type SectionRole } from "@momo/music-core";
import { curveHeight, dominantMood, moodCubics, phraseState } from "@momo/music-core/mood-curve";
import type { MoodDraft, MoodPoint } from "@momo/music-core";
import { coverage, popPrompt, knownLyric, type PopProfile } from "@momo/music-core/pop";
import { lyricCraft, lyricForm, writingGuides } from "#lyric-craft";
import { draftProsody } from "@momo/music-core/lyric-prosody";
import { stories, shortSecond } from "#lyric-scenes";
import { endRhyme } from "#rhyme";
import { freeVerse, lyricReview } from "#lyric-review";

type LyricSlot = {
  id: string; role: SectionRole; section: number; notes: Note[]; emotion?: string; moods?: MoodInterval[];
  waveform?: { level: number; rise: number }; peakOnset?: number;
};
type Context = { cantonese?: boolean; pop?: PopProfile; bpm: number; key: string; scene?: string; interpretation?: string; compositionIntent?: string };

// Read the envelope on the score clock. Sample in time, so drawing extra points
// around a turn doesn't give it more weight than a long, quiet passage.
function phraseWaveform(slot: LyricSlot, parts: MoodInterval[], path: ReturnType<typeof moodCubics>, beats: number) {
  const first = parts[0], last = parts.at(-1)!;
  let level = 0;
  for (let i = 0; i < 12; i++) {
    const x = first.start + (last.end - first.start) * (i + .5) / 12;
    const part = parts.find(p => p.end >= x)!;
    level += curveHeight(path, x) ?? part.from + (part.to - part.from) * (x - part.start) / (part.end - part.start);
  }
  slot.waveform = { level: +(level / 12).toFixed(2), rise: +(last.to - first.from).toFixed(2) };
  const peak = parts.reduce((a, b) => a.high >= b.high ? a : b);
  if (peak.high - Math.min(...parts.map(p => p.low)) < .05) return;
  const beat = (peak.to > peak.from ? peak.end : peak.start) * beats;
  const onsets = [...new Set(slot.notes.map(n => n.beat))];
  slot.peakOnset = onsets.reduce((best, t, i) => Math.abs(t - beat) < Math.abs(onsets[best] - beat) ? i : best, 0) + 1;
}

function phraseTarget(slot: LyricSlot, fallback: number) {
  if (!slot.waveform) return fallback;
  const { level, rise } = slot.waveform;
  return Math.max(6, Math.min(11, Math.round(5 + 6 * level + rise)));
}

export function planLyrics(notes: Note[], sections: ScoreSection[] = [], mood?: {
  timeline: MoodInterval[]; curve?: MoodPoint[]; beats: number; pop?: PopProfile; drawMode?: MoodDraft["drawMode"];
}): LyricSlot[] {
  if (!notes.length) return [];
  const path = moodCubics(mood?.curve ?? []);
  const quiet = (chunk: Note[]) => mood?.drawMode === "waveform" && mood.beats > 0 &&
    (curveHeight(path, (chunk[0].beat + chunk.at(-1)!.beat) / (2 * mood.beats)) ?? 1) < .45;
  const sorted = [...notes].sort((a, b) => a.beat - b.beat);
  const ranges = sections.length ? sections : [{
    role: "verse" as const, start: sorted[0].beat, end: sorted.at(-1)!.beat + sorted.at(-1)!.length,
  }];
  const slots: LyricSlot[] = [];
  let next = 0;
  const occurrences = new Map<SectionRole, number>();
  const refrains = ranges.filter(s => s.role === 'chorus').length;
  for (const section of ranges) {
    const occurrence = (occurrences.get(section.role) ?? 0) + 1;
    occurrences.set(section.role, occurrence);
    while (next < sorted.length && sorted[next].beat < section.start) next++;
    const chunks = new Map<number, Note[]>();
    while (next < sorted.length && sorted[next].beat < section.end) {
      const note = sorted[next++];
      // Two four-beat breaths can belong to one complete sentence.
      if (section.role === "intro" && ranges.length > 1) continue;
      if (section.role === "outro" && section.end-section.start >= 8 && note.beat >= section.end-4) continue;
      const phrase = Math.floor((note.beat - section.start) / 8);
      if (section.role === "chorus" && phrase >= 4) continue;
      const chunk = chunks.get(phrase);
      if (chunk) chunk.push(note);
      else chunks.set(phrase, [note]);
    }
    const phrases: Note[][] = [];
    for (const notes of chunks.values()) {
      const last = phrases.at(-1);
      // Sparse waveform passages can take four bars to carry one complete line.
      const sparse = last && quiet(last) && quiet(notes);
      if (last && new Set(last.map(note => note.beat)).size < (sparse ? 9 : 6)
          && new Set([...last,...notes].map(n => n.beat)).size <= (sparse ? 17 : 13)) last.push(...notes);
      else phrases.push(notes);
    }
    const last = phrases.at(-1);
    if (last && phrases.length > 1 && new Set(last.map(note => note.beat)).size < 5 && phrases.at(-2)!.length + last.length <= 14) {
      phrases.pop();
      phrases.at(-1)!.push(...last);
    }
    for (const [phrase, phraseNotes] of phrases.entries()) {
      if (section.role === "outro" && phrase > 0) continue;
      const response = phrase > 0 && occurrence === refrains && refrains > 1 && phrase === phrases.length - 1;
      const short = new Set(phraseNotes.map(n => n.beat)).size < 6;
      const id = section.role === "chorus" ? "chorus-" + (phrase + 1)
        + (response ? "-answer" : "") + (short ? "-short-" + occurrence : "") : section.role + "-" + (slots.length + 1);
      const slot: LyricSlot = { role: section.role, section: occurrence, notes: phraseNotes, id };
      if (mood?.timeline.length && mood.beats > 0) {
        const start = phraseNotes[0].beat / mood.beats;
        const end = Math.min(section.end,Math.max(...phraseNotes.map(n=>n.beat+n.length))) / mood.beats;
        const parts = phraseState(mood.timeline, start, end, path);
        slot.moods = parts.slice(0, 8);
        if (mood.drawMode === "waveform") {
          if (parts.length) phraseWaveform(slot, parts, path, mood.beats);
        } else slot.emotion = dominantMood(mood.timeline, start, end);
        const earlier=section.role==="chorus" && slots.find(s=>s.id===id);
        if(earlier && slot.emotion && earlier.emotion!==slot.emotion)slot.id+="-state-"+occurrence;
      }
      slots.push(slot);
    }
  }
  return slots;
}

function distinctSlots(slots: LyricSlot[]) {
  const unique = new Map<string, LyricSlot>();
  for (const slot of slots) {
    const previous = unique.get(slot.id);
    if (!previous || syllables(slot) < syllables(previous)) unique.set(slot.id, slot);
  }
  return [...unique.values()];
}

const syllables = (slot: LyricSlot) => new Set(slot.notes.map(note => note.beat)).size;
// Inverse of the onset slicing in alignLyricLines, accounting for melismas.
const accentAt = (onset: number, length: number, capacity: number) => Math.ceil(onset * length / capacity);

type LyricRevision = { draft: Map<string, string> } | { issue: string };

const promptMoods = (slot: LyricSlot) => slot.moods?.map(part => ({
  ...part, start: +part.start.toFixed(3), end: +part.end.toFixed(3),
  from: +part.from.toFixed(3), to: +part.to.toFixed(3), low: +part.low.toFixed(3), high: +part.high.toFixed(3),
}));

export function songLyricPrompt(slots: LyricSlot[], intent: string, context: Context, revision?: LyricRevision) {
  const phrases = distinctSlots(slots).map(slot => {
    const first = slot.notes[0];
    const last = slot.notes.at(-1)!;
    const rhythm = [...new Set(slot.notes.map(note => +(note.beat - first.beat).toFixed(2)))];
    const chorus = slot.role === "chorus";
    const median = chorus ? context.pop?.refrain ?? coverage.refrain.quartiles[1]
      : context.pop?.units ?? coverage.verse.quartiles[1];
    const number = Number(slot.id.match(/\d+/)?.[0] ?? 1);
    const target = Math.min(syllables(slot), phraseTarget(slot, Math.round(median ?? 9) + (number % 3 - 1)));
    const peak = slot.peakOnset ?? rhythm.indexOf(+(slot.notes.reduce((a,b)=>a.velocity>b.velocity?a:b).beat-first.beat).toFixed(2))+1;
    return { slot: slot.id, target, role: slot.role, section: slot.section, syllables: syllables(slot), endingBeat: +(last.beat - first.beat + last.length).toFixed(2),
      rhythm, waveform: slot.waveform, peakSyllable: slot.waveform ? accentAt(peak, target, rhythm.length) : peak,
      range: [Math.min(...slot.notes.map(n=>n.pitch)),Math.max(...slot.notes.map(n=>n.pitch))],
      contour: last.pitch > first.pitch ? "上行" : last.pitch < first.pitch ? "下行" : "持平",
      emotion: slot.emotion, moods: promptMoods(slot) };
  });
  const editing = revision && "draft" in revision;
  const review = editing ? lyricReview(distinctSlots(slots).map(({id,role,section}) =>
    ({ id,role,section,text:revision.draft.get(id) ?? "" })), intent + " " + (context.compositionIntent ?? ""), context.cantonese) : undefined;
  if (review && editing) {
    review.notes.push(...draftProsody(slots, revision.draft, context.bpm, context.cantonese));
  }
  const instruction = editing
    ? `按 craft 复核 draft，参考 review.notes 逐处决定改留。review.endings 给出副歌槽位、尾字和${context.cantonese ? "粤拼韵母" : "普通话宽韵"}，供朗读校对。提交完整终稿。\n`
    : revision ? "按 issue 修复不适合演唱的部分，返回完整歌词。\n" : "";
  const form = slots.reduce<{ role: SectionRole; section: number; slots: string[];
    emotions?: { slot: string; moods: ReturnType<typeof promptMoods> }[] }[]>((sections, slot) => {
    const tail = sections.at(-1);
    const section = tail?.role === slot.role && tail.section === slot.section
      ? tail : { role: slot.role, section: slot.section, slots: [] };
    if (section !== tail) sections.push(section);
    section.slots.push(slot.id);
    if (slot.moods?.length) (section.emotions ??= []).push({ slot: slot.id, moods: promptMoods(slot) });
    return sections;
  }, []);
  const targetGuide = slots.some(slot => slot.waveform)
    ? "waveform 给出手绘波形的乐句平均强度 level（0–1）和首尾变化 rise（正为渐强）。target 是按波形调整的建议字数。弱处用短句给尾字留余韵，渐强时推动动作，峰值字位唱出关键选择，回落时交代后果。强弱不代表喜悲。"
    : "target 为榜单分句参考，";
  return popPrompt(context.pop) + instruction +
    `按照 craft 和 guides 写原创${context.cantonese ? "粤语流行歌词，使用自然粤语口语和粤语韵脚，按字调与旋律走向选字" : "普通话流行歌词"}。人物、场景与要求以 intent 为先，compositionIntent 和 scene 可补全创作背景。用户指定的写法优先。不要输出构思和评语。
form 是演唱顺序。先分清各段承担的情感变化，再填写 phrases。emotion 和 moods 标出状态与走势，转换时写出促成变化的动作或发现。按实际乐句起伏写，peakSyllable 是力度峰值字位，尽量安排能唱开的实词。state 变体保留副歌意象，用新动作回应前文。重复槽位复用同一句，末次副歌带 answer 的槽位可改写为回应。${targetGuide}syllables 是能容纳的汉字上限，rhythm 是相对起音拍位。每个槽位只写一行汉字和标点。极短处可以留空给器乐。
只返回 {"lines":[{"slot":"给出的槽位编号","text":"这一行歌词"}]}，逐一覆盖给出的槽位。
` +
    JSON.stringify({ intent, ...context, phrases, form, craft: lyricCraft,
      guides: writingGuides([intent,context.compositionIntent,context.scene].join(" "), !!revision),
      formGuide: lyricForm([intent,context.compositionIntent,context.scene].join(" "),context.pop?.seed),
      ...(editing ? { draft: Object.fromEntries(revision.draft), review } : revision ? { issue: revision.issue } : { draftOnly: true }),
    });
}

export function parseSongLyrics(raw: string, slots: LyricSlot[]) {
  const { lines } = parseModelResult(raw, "lines");
  const expected = distinctSlots(slots);
  const text = new Map<string, string>();
  lines.forEach((line: unknown, index: number) => {
    // Models sometimes return the earlier positional lines contract.
    const value = typeof line === "string" ? { slot: expected[index]?.id, text: line }
      : line as { slot?: unknown; text?: unknown } | null;
    if (typeof value?.slot === "string" && typeof value.text === "string")
      text.set(value.slot, value.text.trim().replace(/\s*\r?\n\s*/g, " "));
  });
  if (!expected.every(slot => text.has(slot.id)))
    throw new LyricResponseError("歌词缺少部分乐句。");
  const hasContent = (line: string) => /[\p{L}\p{N}]/u.test(line);
  if (expected.some(slot => text.get(slot.id) && !hasContent(text.get(slot.id)!)))
    throw new LyricResponseError("部分乐句只有标点或符号，缺少可以演唱的歌词。");
  if (expected.some(slot => /[^\p{Script=Han}\p{P}\s]/u.test(text.get(slot.id)!)))
    throw new LyricResponseError("请将字母和数字改写为普通话可演唱的汉字。");
  if (expected.some(slot => lyricUnits(text.get(slot.id)!).length > syllables(slot)))
    throw new LyricResponseError("部分歌词超出对应乐句的音节容量。");
  const verse = expected.filter(slot => slot.role === "verse").map(slot =>
    text.get(slot.id)!.replace(/[\s\p{P}\p{S}]/gu, "")).filter(Boolean);
  if (verse.length >= 4 && new Set(verse).size < Math.ceil(verse.length * 0.75))
    throw new LyricResponseError("主歌重复过多，情境没有推进。");
  const sung = expected.filter(slot => text.get(slot.id));
  if (!sung.length || (expected.length >= 4 && sung.length < Math.ceil(expected.length / 2)))
    throw new LyricResponseError("歌词留白过多，请补全叙事。");
  if (sung.some(slot => syllables(slot) >= 3 && lyricUnits(text.get(slot.id)!).length < 2))
    throw new LyricResponseError("短句需要表达一个完整动作或意象，避免用单字填充。");
  const roomy = sung.filter(s => (s.role === "verse" || s.role === "chorus") && syllables(s) >= 8);
  if (roomy.length >= 4 && roomy.filter(s => lyricUnits(text.get(s.id)!).length <= 5).length >= roomy.length / 2)
    throw new LyricResponseError("长乐句被写成连续碎句，请按 target 补足人物选择、后果和情感转折。");
  const hooks = expected.filter(s => s.role === "chorus" && syllables(s) >= 6);
  if (hooks.length >= 2 && new Set(hooks.map(s => text.get(s.id)!.replace(/[\s\p{P}]/gu, "")).filter(Boolean)).size < 2)
    throw new LyricResponseError("副歌需要一句核心句和一句不同的回应。");
  const placeholders = new Set(["第一行歌词", "第二行歌词", "这一行歌词", "给出的歌词"]);
  if ([...text.values()].some(line => placeholders.has(line)))
    throw new LyricResponseError("歌词仍包含示例占位文字。");
  return text;
}

type Story = keyof typeof stories;
function chooseStory(intent: string, context: Context): Story {
  const themes: [RegExp, Story][] = [
    [/父亲|爸爸|老爸|父子|父女|单车|自行车/, "father"],
    [/母亲|妈妈|母女|母子|暗袋/, "mother"],
    [/初恋|心动|暗恋|甜蜜|热恋|告白|耳机|暧昧/, "crush"],
    [/雪|冬天|冬日|结霜/, "snow"],
    [/钥匙|退房|空房|搬出|搬离|旧居/, "key"],
    [/加班|夜班|通勤|打工|返工|城市生活|全家福/, "city"],
    [/雨|伞/, "rain"],
    [/失恋|前任|分手|分开|失去的爱/, "breakup"],
    [/成长|岁月|人生|和解|理想|梦想|长大|焦虑|日历|职场/, "growing"],
    [/离别|远方|远行|离家|返乡|旅途|车站|故乡|想家|车票/, "distance"],
    [/温暖|亲情|家人|照顾|吃饭/, "warm"],
    [/舞曲|跳舞|派对|蹦迪|律动/, "dance"],
    [/夜|失眠|孤独|独处|等人/, "night"],
  ];
  const descriptions = [intent, context.compositionIntent, context.scene, context.interpretation];
  for (const description of descriptions) {
    const match = themes.find(([pattern]) => pattern.test(description ?? ""));
    if (match) return match[1];
  }
  return /思念|想念/.test(descriptions.join(" ")) ? "distance" : "plain";
}

// Alternatives within a line carry the same dramatic beat. Rank them for the
// available onsets and the preceding couplet without chopping a sentence.
function chooseLine(options: string[], slot: LyricSlot, target: number, partner: string, variant: number, cantonese = false) {
  if (!options.length) return "";
  const capacity = syllables(slot);
  const family = partner && endRhyme(partner, cantonese);
  const ranked = options.filter(line => line.length <= capacity && !knownLyric(line))
    .map((line,i) => {
      const echo = family && endRhyme(line, cantonese) === family && line.at(-1) !== partner.at(-1);
      const weak = slot.peakOnset && /[的得地了着和与而嘅]/.test(line[accentAt(slot.peakOnset, line.length, capacity) - 1]);
      return {line, score: Math.abs(line.length-target) + (weak ? 2 : 0) - (echo ? 2 : 0) - (i === variant%options.length ? 1.25 : 0)};
    });
  return ranked.sort((a,b) => a.score - b.score)[0]?.line ?? "";
}

export function localSongLyrics(slots: LyricSlot[], intent: string, context: Context) {
  const theme = chooseStory(intent, context);
  const story = stories[theme];
  const unique = distinctSlots(slots);
  const counters = new Map<string, number>();
  const result = new Map<string,string>();
  const prompt = [intent,context.compositionIntent,context.scene].filter(Boolean).join(" ");
  const free = freeVerse(prompt);
  const variant = ((context.pop?.seed ?? 1)-1 + Number(/释然|放下|明亮|希望/.test(prompt))) >>> 0;
  const hooks: string[] = [];
  for (const slot of unique) {
    const chapter = slot.role === "verse" ? slot.section === 1 ? "first" : "second"
      : slot.role === "bridge" ? "bridge" : slot.role === "chorus" ? "hook" : "end";
    const index = counters.get(chapter) ?? 0;
    counters.set(chapter, index + 1);
    const hook = chapter === "hook";
    const position = hook ? Number(slot.id.split("-")[1]) - 1 : index;
    const count = slots.filter(s => s.role === slot.role && s.section === slot.section).length;
    const compact = chapter === "second" && count === 4 ? shortSecond[theme] : undefined;
    const chapterLines = (compact ?? story[chapter]).split(" ");
    const width = Math.min(chapterLines.length, count);
    // Keep the opening image and the couplet that changes its meaning.
    const cut = chapter === "second" && width >= 4 ? width-2
      : chapter === "bridge" && width >= 2 ? 0 : width;
    const sourceIndex = position < cut || hook ? position : position + chapterLines.length - width;
    let line = slot.id.includes("-answer") ? story.answer : chapterLines[sourceIndex];
    if (chapter === "bridge" && width === 2 && theme === "distance")
      line = ["你说别折腾了", "却又问我几点到"][position];
    const partner = hook && !free ? hooks[position-2] || hooks[position-1] || "" : "";
    const median = hook ? context.pop?.refrain ?? coverage.refrain.quartiles[1] : context.pop?.units ?? coverage.verse.quartiles[1];
    const target = phraseTarget(slot, median ?? 9);
    const part = hook ? (position % 2 ? 3 : 0) : ["first","second","bridge","end"].indexOf(chapter);
    const brief = story.small.split(" ")[part];
    const options = line?.split("|") ?? [];
    if (slot.waveform && !hook && index === 0) options.push(brief);
    let chosen = chooseLine(options,slot,target,partner,variant,context.cantonese);
    if (!chosen && slot.id.includes("-answer"))
      chosen = chooseLine(chapterLines[position]?.split("|") ?? [],slot,target,partner,variant,context.cantonese);
    if (!chosen && (hook || index === 0)) {
      chosen = chooseLine([brief,story.tiny.split(" ")[part]],slot,target,"",0);
    }
    if (hook && !slot.id.includes("-answer")) hooks[position] = chosen;
    result.set(slot.id, chosen);
  }
  return result;
}

export function fitSongLyrics(slots: LyricSlot[], text: Map<string, string>) {
  const sung = slots.map(slot => ({ notes: slot.notes, text: text.get(slot.id)! })).filter(slot => slot.text);
  const words = sung.flatMap((slot, index) => {
    const line = alignLyricLines([slot.text], slot.notes);
    if (line.length && index < sung.length - 1) line[line.length - 1].text += "\n";
    return line;
  });
  return { lines: sung.map(slot => slot.text), words };
}

export function suppliedLyricLines(intent: string) {
  const explicit = /^\s*歌词(?:原文)?\s*[:：]\s*/u.test(intent);
  const text = intent.replace(/^\s*歌词(?:原文)?\s*[:：]\s*/u, "");
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const instruction = /^(?:请(?:为.+)?(?:写|生成|创作)|帮我(?:写|生成|创作)|根据.+(?:写|生成|创作)|(?:主题|题材|场景|要求|风格)\s*[:：])/u;
  const directions = /^(?:(?:主题|场景|风格|要求)\s*[:：]|(?:主歌|副歌|桥段|结尾|第[一二三四]段)\s*[:：]?\s*(?:请|写|要|用|改成|突出|描写|押韵))/u;
  return explicit || (lines.length > 1 && !instruction.test(lines[0]) && !lines.some(line => directions.test(line))) ? lines : [];
}
