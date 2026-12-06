import { alignLyricLines, lyricUnits, LyricResponseError, parseModelResult, type MoodInterval, type Note, type ScoreSection, type SectionRole } from "@momo/music-core";
import { dominantMood, overlappingMood } from "@momo/music-core/mood-curve";

type LyricSlot = { id: string; role: SectionRole; section: number; notes: Note[]; emotion?: string; moods?: MoodInterval[] };
type Context = { bpm: number; key: string; scene?: string; interpretation?: string; compositionIntent?: string };

export function planLyrics(notes: Note[], sections: ScoreSection[] = [], mood?: { timeline: MoodInterval[]; beats: number }): LyricSlot[] {
  if (!notes.length) return [];
  const sorted = [...notes].sort((a, b) => a.beat - b.beat);
  const ranges = sections.length ? sections : [{
    role: "verse" as const, start: sorted[0].beat, end: sorted.at(-1)!.beat + sorted.at(-1)!.length,
  }];
  const slots: LyricSlot[] = [];
  let next = 0;
  const occurrences = new Map<SectionRole, number>();
  const emotions = new Map<string, number>();
  for (const section of ranges) {
    const occurrence = (occurrences.get(section.role) ?? 0) + 1;
    occurrences.set(section.role, occurrence);
    while (next < sorted.length && sorted[next].beat < section.start) next++;
    const chunks = new Map<number, Note[]>();
    while (next < sorted.length && sorted[next].beat < section.end) {
      const note = sorted[next++];
      const phrase = Math.floor((note.beat - section.start) / 8);
      if (section.role === "chorus" && phrase >= 2) continue;
      const chunk = chunks.get(phrase);
      if (chunk) chunk.push(note);
      else chunks.set(phrase, [note]);
    }
    const phrases: Note[][] = [];
    for (const notes of chunks.values()) {
      const last = phrases.at(-1);
      if (last && new Set(last.map(note => note.beat)).size < 4) last.push(...notes);
      else phrases.push(notes);
    }
    const last = phrases.at(-1);
    if (section.role !== "chorus" && last && phrases.length > 1 && new Set(last.map(note => note.beat)).size < 4) {
      phrases.pop();
      phrases.at(-1)!.push(...last);
    }
    for (const [phrase, phraseNotes] of phrases.entries()) {
      let id = section.role === "chorus" ? "chorus-" + (phrase % 2 + 1) : section.role + "-" + (slots.length + 1);
      const slot: LyricSlot = { role: section.role, section: occurrence, notes: phraseNotes, id };
      if (mood?.timeline.length && mood.beats > 0) {
        const start = (phrase === 0 ? section.start : phraseNotes[0].beat) / mood.beats;
        const end = (phrases[phrase + 1]?.[0].beat ?? section.end) / mood.beats;
        slot.emotion = dominantMood(mood.timeline, start, end);
        slot.moods = overlappingMood(mood.timeline, start, end).slice(0, 8)
          .map(part => ({ ...part, start: Math.max(start, part.start), end: Math.min(end, part.end) }));
        if (section.role === "chorus" && slot.emotion) {
          if (!emotions.has(slot.emotion)) emotions.set(slot.emotion, emotions.size + 1);
          id += "-mood-" + emotions.get(slot.emotion);
          slot.id = id;
        }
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

type LyricRevision = { draft: Map<string, string> } | { issue: string };

const promptMoods = (slot: LyricSlot) => slot.moods?.map(part => ({
  ...part, start: +part.start.toFixed(3), end: +part.end.toFixed(3),
}));

export function songLyricPrompt(slots: LyricSlot[], intent: string, context: Context, revision?: LyricRevision) {
  const phrases = distinctSlots(slots).map(slot => {
    const first = slot.notes[0];
    const last = slot.notes.at(-1)!;
    const rhythm = [...new Set(slot.notes.map(note => +(note.beat - first.beat).toFixed(2)))];
    return { slot: slot.id, role: slot.role, section: slot.section, syllables: syllables(slot), endingBeat: +(last.beat - first.beat + last.length).toFixed(2),
      rhythm,
      contour: last.pitch > first.pitch ? "上行" : last.pitch < first.pitch ? "下行" : "持平",
      emotion: slot.emotion, moods: promptMoods(slot) };
  });
  const editing = revision && "draft" in revision;
  const instruction = editing
    ? "审读 draft 并提交完整终稿。逐句朗读，检查谁在做什么、物件如何使用，修掉不合常理的动作和断开的句子。检查主歌是否每段提供新事实或新视角，结尾的行动是否由前面的故事促成。重写套句和单字填充，保留成立的句子。\n"
    : revision ? "上次结果未能付诸演唱。根据 issue 纠正问题，再按曲式重写完整歌词。\n" : "";
  const form = slots.reduce<{ role: SectionRole; section: number; slots: string[];
    emotions?: { slot: string; moods: ReturnType<typeof promptMoods> }[] }[]>((sections, slot) => {
    const tail = sections.at(-1);
    const section = tail?.role === slot.role && tail.section === slot.section
      ? tail : { role: slot.role, section: slot.section, slots: [] };
    if (section !== tail) sections.push(section);
    section.slots.push(slot.id);
    if (slot.moods?.some(part => part.category)) (section.emotions ??= []).push({ slot: slot.id, moods: promptMoods(slot) });
    return sections;
  }, []);
  return instruction +
    `为这首中文流行歌写原创歌词。优先从 intent 取人物关系与题材，用 scene 支撑场景。想清人物想做什么、又为什么迟迟没做。用同一个物件或动作贯穿全歌。第一段主歌让人看见它，后续主歌补上此前没说的事情，让人重新理解它。副歌写简短可唱的核心句，歌词会原样回归，每次回归的含义由前面的故事推进。桥段让人物做出选择，尾奏回到开头的物件或动作，留下可感知的变化。短曲缺少桥段时，把选择写进后段主歌；只够写一句时，用一个带动作的细节表现矛盾。少解释，多写看得见的细节。避免通用口号、堆砌比喻和副歌以外的无意义重复。
compositionIntent 是生成曲谱时的原始创作描述，可补全配词要求中的人物、时代和场景。第二段主歌拓宽视角，写另一人的处境、过去的事件或这个选择对别人造成的后果。用日常动作和自然口语把情节连起来。
form 是歌曲的实际段落顺序，emotions 标出有明确情绪的乐句及其实际位置，重复出现的槽位用同一句。emotion 是当前乐句的主要情绪，moods 是画布覆盖到这一句的区间和走势，start 和 end 是歌曲进度。用符合情绪的具体动作和意象写出变化，沿用前文的场景和物件。不同情绪的副歌槽位可以在同一主题上变化。没有情绪名称时，按走势和场景推进。每个 phrases 项只写一行。rhythm 是句内的相对起音拍位。普通话歌词只用汉字和标点，汉字数不能超过 syllables，长音可以拖唱。乐句太短时可输出空字符串，让该处留给器乐。只返回 {"lines":[{"slot":"给出的槽位编号","text":"这一行歌词"}]}，逐一覆盖给出的槽位。
` +
    JSON.stringify({ intent, ...context, phrases, form,
      ...(editing ? { draft: Object.fromEntries(revision.draft) } : revision ? { issue: revision.issue } : { draftOnly: true }),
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
  const placeholders = new Set(["第一行歌词", "第二行歌词", "这一行歌词", "给出的歌词"]);
  if ([...text.values()].some(line => placeholders.has(line)))
    throw new LyricResponseError("歌词仍包含示例占位文字。");
  return text;
}

const themes = {
  night: {
    intro: ["车站打烊", "窗还开着", "楼道有风"],
    verse: [["我照旧摆两杯", "以为你会回来", "隔墙有脚步", "我起身开门", "夜班人回来了", "我轻轻带上门"],
      ["想起你值夜班", "也曾独自等我", "你把饭温着", "换过三回水", "我那时总说忙", "忘了问你累吗"]],
    chorus: [["我还在等这一扇门开", "我还在等门开", "我还等门开", "还等门开", "还在等", "等门"], ["也想有人问我累不累", "也想有人等我", "也想有人等", "等我回来", "等我回", "等我"]],
    bridge: ["拨通电话", "你累了吗", "你说还好", "约在街口"],
    outro: ["下楼赴约", "窗有晨光", "车站开了"],
    ending: ["下楼了", "赴约"],
    turn: [["我摆两杯", "摆两杯", "两杯"], ["你也等我", "你也等", "等我"]],
  },
  rain: {
    intro: ["雨斜了", "伞偏了", "半边湿", "站牌凉"],
    verse: [["我留半边空", "伞下只有我", "右肩先湿了", "才想起你走", "末班车进站", "我没收那伞", "等水积成圈", "圈里没有你"],
      ["我把伞移正", "右肩没再湿", "伞骨还弯着", "是上回那阵风", "我蹲下来修", "才发现能用", "我也可以是", "伞下那个人"]],
    chorus: [["给我半边伞", "半边给我", "撑伞", "伞"], ["够我走回家", "够我回家", "回家", "家"]],
    bridge: ["不用等晴", "水还在滴", "我先迈步", "鞋会晾干"],
    outro: ["两肩都暖", "伞靠门边", "水落一地", "我到家了"],
    ending: ["到家了", "到家"],
    turn: [["半边空着", "半边空", "空伞"], ["伞撑正了", "伞撑正", "撑正"]],
  },
  warm: {
    intro: ["水开了", "杯温了", "窗有雾", "天还早"],
    verse: [["你忙得忘喝水", "我把水晾温", "问起今天忙吗", "你只点点头", "我把空碗接过", "洗去昨夜的冷", "水把手冲暖", "你没听见我说"],
      ["醒来杯是温的", "那天轮到我", "杯底压张纸", "只写慢点喝", "你的鞋已不在", "原来那杯水", "也有人替我晾", "才去赶那班车"]],
    chorus: [["给你留杯温水", "留杯温水", "温水", "水"], ["等你慢慢喝", "等你慢喝", "慢喝", "等"]],
    bridge: ["晾两杯水", "谁回谁喝", "窗开一缝", "让雾散开"],
    outro: ["两只空杯", "排在窗边", "你推开窗", "我擦干水"],
    ending: ["两空杯", "空杯"],
    turn: [["替你晾水", "给你晾", "晾水"], ["你也晾水", "替我晾", "也晾"]],
  },
  distance: {
    intro: ["车进站", "票折了", "灯闪了", "门开了"],
    verse: [["你把车票折好", "放进我掌心", "说别坐过站", "我装没听清", "门关得太快", "手还在窗边", "城退得很慢", "我没回头看"],
      ["旧票写新门牌", "是这边的门牌", "票留了几年", "字已经淡了", "我认得那道折", "不认得那阵慌", "回家的那条路", "也能从这里起"]],
    chorus: [["我还留着票", "还留着票", "留票", "票"], ["不再等返程", "不等回程", "返程", "走"]],
    bridge: ["按新门铃", "听见有人", "问谁来了", "我说回家"],
    outro: ["把票收好", "压在桌角", "折痕一边", "是新门牌"],
    ending: ["收好票", "收票"],
    turn: [["你折车票", "你折票", "折票"], ["写新门牌", "新门牌", "新址"]],
  },
  plain: {
    intro: ["桌抽屉", "有张纸", "背面白", "折痕深"],
    verse: [["怕写完那封信", "就搁下了笔", "纸压在书底", "角露了一点", "擦桌的时候", "我总绕过去", "怕拈起那页", "就要把它读完"],
      ["我把信翻过来", "背面还能写", "搬家那一天", "书摞成两摞", "我认出笔迹", "也认出迟疑", "剩下半张白", "还可以写别的"]],
    chorus: [["别替我写完", "留半页白", "留白", "白"], ["我还有半页", "还有半页", "半页", "写"]],
    bridge: ["提笔写下", "今天日期", "光照桌面", "我没遮住"],
    outro: ["笔过折痕", "纸在桌面", "墨还未干", "我没收起"],
    ending: ["墨未干", "新墨"],
    turn: [["怕寄那信", "不敢寄", "怕寄"], ["翻过旧信", "翻过去", "翻页"]],
  },
  city: {
    intro: ["街灯亮", "末班车过", "楼下还亮"],
    verse: [["爸还没下班", "饭热了两遍", "他说先吃吧", "我答应得快", "饭盒盖得紧", "鞋带系得慢"],
      ["我送饭过去", "隔着玻璃看", "他靠着门睡", "手还攥着单", "上头是人名", "背面记着我"]],
    chorus: [["留一口热饭", "留口热饭", "留口饭", "留饭"], ["给还在路上的人", "给晚归的人", "等你下班", "等你回来", "等你来", "等你"]],
    bridge: ["我敲敲玻璃", "他说你怎么来", "我让他先吃", "他分给我一半"],
    outro: ["一起回家", "饭盒空了", "他走在前面"],
    turn: [["爸没下班", "爸夜班", "夜班"], ["我去送饭", "去送饭", "送饭"]],
    ending: ["回家了", "回家"],
  },
} as const;

export function localSongLyrics(slots: LyricSlot[], intent: string, context: Context) {
  const matches = [
    { pattern: /加班|夜班|通勤|末班车|打工|返工|城市生活/u, theme: themes.city },
    { pattern: /离别|远方|远行|离家|返乡|旅途/u, theme: themes.distance },
    { pattern: /失恋|分手|撕心裂肺|孤独|失眠/u, theme: themes.night },
    { pattern: /雨|雪/u, theme: themes.rain },
    { pattern: /夜|独处/u, theme: themes.night },
    { pattern: /思念|想念/u, theme: themes.distance },
    { pattern: /温暖|温柔|快乐|希望|明亮|家人|照顾/u, theme: themes.warm },
  ];
  const theme = [intent, context.compositionIntent, context.scene, context.interpretation]
    .map(description => matches.find(({ pattern }) => pattern.test(description ?? ""))?.theme)
    .find(Boolean) ?? themes.plain;
  const counters = new Map<string, number>();
  const emotionLines = [
    { pattern: /伤心|低落/u, lines: ["我把声音放轻", "话停在嘴边", "低下头"] },
    { pattern: /焦虑|紧张/u, lines: ["我攥紧了衣角", "手心出了汗", "又回头"] },
    { pattern: /思念|怀念/u, lines: ["我还记得那天", "又想起那天", "想那天"] },
    { pattern: /释然|放下/u, lines: ["我慢慢松开手", "我松开了手", "松开手"] },
    { pattern: /开心|兴奋|期待/u, lines: ["脚步轻了起来", "我快走两步", "快两步"] },
  ];
  return new Map(distinctSlots(slots).map(slot => {
    const capacity = syllables(slot);
    const group = slot.role + slot.section;
    const index = counters.get(group) ?? 0;
    counters.set(group, index + 1);
    const opening = slot.role === "chorus" ? slot.id.startsWith("chorus-1") : index === 0;
    const emotional = opening && slot.emotion && emotionLines.find(({ pattern }) => pattern.test(slot.emotion!))
      ?.lines.find(line => lyricUnits(line).length <= capacity);
    if (emotional) return [slot.id, emotional];
    if (slot.role === "chorus") {
      const variants = theme.chorus[slot.id.startsWith("chorus-1") ? 0 : 1];
      return [slot.id, variants.find(line => {
        const length = lyricUnits(line).length;
        return length <= capacity && (length >= 2 || slots.length === 1);
      }) ?? ""];
    }
    const verse = Math.min(slot.section - 1, 1);
    const chapter = slot.role === "verse" ? theme.verse[verse] : theme[slot.role];
    const preferred = chapter[index];
    if (preferred === undefined) return [slot.id, ""];
    if (lyricUnits(preferred).length <= capacity) return [slot.id, preferred];
    if (slot.role === "outro" && index > 0) return [slot.id, ""];
    const compactLines = slot.role === "outro" ? theme.ending
      : slot.role === "verse" && index === 0 ? theme.turn[verse] : [];
    const compact = compactLines.find(line => lyricUnits(line).length <= capacity);
    return [slot.id, compact ?? ""];
  }));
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
  return explicit || (lines.length > 1 && !instruction.test(lines[0])) ? lines : [];
}
