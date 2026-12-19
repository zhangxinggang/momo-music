import { alignLyricLines, lyricUnits, LyricResponseError, parseModelResult, type MoodInterval, type Note, type ScoreSection, type SectionRole } from "@momo/music-core";
import { dominantMood, overlappingMood } from "@momo/music-core/mood-curve";
import { coverage, popPrompt, knownLyric, type PopProfile } from "@momo/music-core/pop";
import { lyricCraft } from "@momo/music-core/lyric-score";

type LyricSlot = { id: string; role: SectionRole; section: number; notes: Note[]; emotion?: string; moods?: MoodInterval[] };
type Context = { pop?: PopProfile; bpm: number; key: string; scene?: string; interpretation?: string; compositionIntent?: string };

export function planLyrics(notes: Note[], sections: ScoreSection[] = [], mood?: { timeline: MoodInterval[]; beats: number; pop?: PopProfile }): LyricSlot[] {
  if (!notes.length) return [];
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
      if (last && new Set(last.map(note => note.beat)).size < 6 && new Set([...last,...notes].map(n => n.beat)).size <= 13) last.push(...notes);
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
        const start = (phrase === 0 ? section.start : phraseNotes[0].beat) / mood.beats;
        const end = (phrases[phrase + 1]?.[0].beat ?? section.end) / mood.beats;
        slot.emotion = dominantMood(mood.timeline, start, end);
        slot.moods = overlappingMood(mood.timeline, start, end).slice(0, 8)
          .map(part => ({ ...part, start: Math.max(start, part.start), end: Math.min(end, part.end) }));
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
    const chorus = slot.role === "chorus";
    const median = chorus ? context.pop?.refrain ?? coverage.refrain.quartiles[1]
      : context.pop?.units ?? coverage.verse.quartiles[1];
    const number = Number(slot.id.match(/\d+/)?.[0] ?? 1);
    const target = Math.min(syllables(slot), Math.round(median ?? 9) + (number % 3 - 1));
    return { slot: slot.id, target, role: slot.role, section: slot.section, syllables: syllables(slot), endingBeat: +(last.beat - first.beat + last.length).toFixed(2),
      rhythm,
      contour: last.pitch > first.pitch ? "上行" : last.pitch < first.pitch ? "下行" : "持平",
      emotion: slot.emotion, moods: promptMoods(slot) };
  });
  const editing = revision && "draft" in revision;
  const instruction = editing
    ? "审读 draft 并提交完整终稿。逐句朗读，检查语气是否像人物本人、重音和押韵是否自然，修掉不合常理的动作和断开的句子。检查主歌是否补充了信息，副歌的核心句是否值得再唱一次。重写套句和单字填充，保留成立的句子。\n"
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
  return popPrompt(context.pop) + instruction +
    `为这首中文流行歌写原创歌词。
先确定人物曾相信什么、为了它失去了什么、现在愿意做什么。第一段写有代价的选择，第二段用一件具体小事推翻之前的理解，桥段换到对方的视角。用一个前后含义改变的细节表现人生感悟，避免直接说教。欢乐题材允许轻巧的反差。让副歌首句成为能单独记住的完整心里话，下一句回应或反问，标有 answer 的末次副歌用新的决定回应开头，尾声只留一个具体动作。
target 是参考榜单中文分句和连续重复段估算的目标字数。在 syllables 内长短交错，尽量写成七至十一字的口语句。不要把动作拆成一串三五字短句，不要用同一句情绪动作覆盖不同段落。优先从 intent 取人物关系与题材，用 scene 支撑场景。按用户的题材选择叙事、对话或态度表达。叙事歌让每段新增一个事实；对话歌写短句和言外之意；态度歌可以直说，无需硬编故事。先拟三句角度不同的副歌，在能清楚唱出、贴合人物口吻的候选里选一句，全曲围绕它发展。避免通用口号、网络热词拼盘、倒装押韵。用说话时自然的停顿断句，把关键词放在重拍、长音上；复核多音字和连读是否容易听错。compositionIntent 可补全人物、时代和场景。
form 是歌曲的实际段落顺序，emotions 标出有明确情绪的乐句及其实际位置，重复出现的槽位用同一句。emotion 是当前乐句的主要情绪，moods 是画布覆盖到这一句的区间和走势，start 和 end 是歌曲进度。用符合情绪的具体动作和意象写出变化，沿用前文的场景和物件。不同情绪的副歌槽位可以在同一主题上变化。没有情绪名称时，按走势和场景推进。每个 phrases 项只写一行。rhythm 是句内的相对起音拍位。普通话歌词只用汉字和标点，汉字数不能超过 syllables，长音可以拖唱。乐句太短时可输出空字符串，让该处留给器乐。只返回 {"lines":[{"slot":"给出的槽位编号","text":"这一行歌词"}]}，逐一覆盖给出的槽位。
` +
    JSON.stringify({ intent, ...context, phrases, form, craft: lyricCraft,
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

// Each chapter is ordered. Short scores keep the setup and payoff instead of
// substituting an unrelated mood caption for the first line of each section.
const stories = {
  distance: {
    first: "你把车票折成一扇门 我急着挤进陌生的城 你追着车窗走了几步 我低头假装在找座位 我说等我在那边站稳 就接你来看城里的灯 你笑着把手贴在玻璃上 嘴唇动了动没出声",
    second: "旧票背面写着新门牌 是我搬家那天你记的 你问几路车能到我家 我随口说你别来了 后来收拾你的小抽屉 站名挤满一本旧台历 我走了这么多年 你还在学着怎么靠近我",
    hook: "我把远方走成了日常 却把回家留给了下次 你说趁热喝的那碗汤 在电话里凉了多少次",
    answer: "这次我赶在饭前到", bridge: "电话里你说别折腾了 车费又涨了 我听见你问爸 家里还有没有姜",
    end: "这回换我来敲门", small: "你把车票折好 旧票写新门牌 按新门铃 把票收好", tiny: "你折票 新门牌 敲门 收好票",
  },
  night: {
    first: "我照旧在桌上摆了两杯 楼道里脚步停了又响 我抢在门铃之前开门 邻居笑着问我在等谁 电视里有人在道歉 我替他把音量调低 怕你听见也怕你听不见 那句练了整夜的对不起",
    second: "轮到我等你才明白 从前我说还有五分钟 你就把凉掉的菜热一遍 还得笑着说刚出锅 我总嫌那盏灯太亮 你后来换了小瓦数的 如今隔着这一扇门 我才知道天有多难亮",
    hook: "最慢的是等人回家 钟走了一圈又一圈 我总说快了就快了 你一等就是那么多年",
    answer: "往后我会早一点到家", bridge: "电话接通的时候 我没问你在哪 只问了你一句 你累了吗",
    end: "这次我下楼去接你", small: "我照旧摆两杯 也曾独自等我 你累了吗 下楼赴约", tiny: "两杯 等我 累吗 赴约",
  },
  rain: {
    first: "雨把站牌淋得模糊 我又把伞往左边让 路人提醒我肩膀湿了 我笑着跟他说没关系 那个位置空了半年 走路还是慢你半步 直到风把整把伞吹翻 我才腾出另一只手",
    second: "修伞的人把伞骨掰正 说这把伞还能用很久 我问能不能改小一点 他指着我的右肩笑了 好像过了这许多年 我才第一次看见自己 也在这场雨里走了很远 也会冷也想有人偏心",
    hook: "给自己留半边晴天 别让那场雨下到明年 我也曾是你舍不得 淋湿的那个人啊",
    answer: "今天我把伞撑在中间", bridge: "雨还没停 车已经来了 我把手伸出去 接住几滴再松开",
    end: "我的右肩慢慢干了", small: "我留半边空 我把伞移正 雨还没停 我到家了", tiny: "伞歪了 撑正了 雨落 到家了",
  },
  warm: {
    first: "你把水晾到刚好的温度 又把叮嘱咽回了肚里 我嫌你每天问同一句 在外面有没有好好吃饭 我想讲刚拿到的奖 你却问我瘦了几斤 我把电话挂得太快 没听见你那声叹息",
    second: "那天你说检查没问题 又像往常一样催我忙 我盯着屏幕想了半天 张口却只问你吃了没 到了担心一个人的年纪 才懂得那句话有多轻 轻得能藏下一整晚 辗转反侧的声音",
    hook: "好好吃饭这四个字 藏着多少说不出的事 我学会了你的口气 才听懂你的心事",
    answer: "今晚我回去陪你吃", bridge: "我把汤盛好 先给你晾一晾 你接过去笑我 怎么也唠叨了",
    end: "两只碗挨在了一起", small: "你替我晾水 我学你的口气 我来盛汤 一起吃饭", tiny: "水温了 换我来 盛汤 两只碗",
  },
  plain: {
    first: "搬家翻出十七岁的信 信封上写给多年后的我 他问我有没有走遍世界 有没有活成喜欢的人 我望着没还清的账单 把信往箱底又塞了塞 好像只要迟一点回答 就能再多赢回一点时间",
    second: "女儿踩着纸箱问我 你小时候也会害怕吗 我想起那年躲在门后 没人肯听我说完的话 我把手里的胶带放下 陪她坐到天一点点亮 原来我也能成为当年 那个孩子想遇见的大人",
    hook: "如果那年我能遇见我 会不会肯把委屈说完 梦想还有几站才到呢 先让小小的我靠一靠",
    answer: "这一次我陪你慢慢长大", bridge: "我拆开那封信 终于敢回一句 我没走遍世界 却学会留下来",
    end: "我在信尾签下今天", small: "翻出那封信 我抱住了她 我回了信 墨还没干", tiny: "旧信 抱紧她 回信 墨未干",
  },
  breakup: {
    first: "你的外卖又送到我家 小票上写着别放辣 那时我们为了一顿饭 吵得谁也不肯先回家 我拍了张照准备发你 却看见上次的对话 你问我是不是真的想好 我只回了一个嗯",
    second: "你来取餐没进门 说完谢谢就走下楼梯 那份我以为的双人餐 原来你也分成两顿吃 我一直等着你后悔 好证明我没那么容易忘 可你瘦了我才发现 我也没赢得多漂亮",
    hook: "我差一点就叫你回来 想看你还会不会心软 我们都把沉默当成勇敢 谁肯承认自己怕被丢下",
    answer: "这次我只说路上慢点", bridge: "汤洒了一点 我递给你纸巾 这次谁也没有 再去争个输赢",
    end: "我替你按亮楼道的灯", small: "你忘改地址 原来你也瘦了 汤快凉了 慢点走吧", tiny: "送错了 你瘦了 汤凉 慢点走",
  },
  dance: {
    first: "我把笑练得刚刚好 站在人群最暗的一角 每次音乐快要响起来 就假装忙着回谁的消息 你看穿我笨拙的借口 偏偏也把节奏踩错 那一刻我才舍得笑出声 原来出丑也有人陪着",
    second: "后来你没再来过这里 我也偶尔会慢上半拍 看到有人贴着墙站着 我学你把左右脚跳反 她笑得弯下了腰 像当年我第一次敢抬头 那个让我自在的人 把勇气留在了我身上",
    hook: "慢半拍也能跳到天亮 谁规定快乐要踩在点上 借我一点你的慌张 换你一整晚的月亮",
    answer: "这半拍留给你来开场", bridge: "灯光暗下来 我向角落招手 你看这一拍 谁也没落单",
    end: "再慢半拍也无妨", small: "我躲在角落 我向她招手 灯暗下来 再跳一遍", tiny: "躲起来 招招手 开场 再来",
  },
  city: {
    first: "爸说今晚又要晚点回来 饭热了两遍我有点烦 同学都在等我去看电影 我答应一声就摔上门 那年我怪他总是缺席 连张合照都凑不齐 我发誓等到长大以后 绝不活成他的样子",
    second: "如今我也赶着末班车 女儿在电话那头问我 这一次你能来接我吗 我说忙完这阵就好了 车窗映出我疲惫的脸 忽然和他年轻时重叠 我终于懂了他的难处 却不想让她也等好多年",
    hook: "我们都说忙完就回家 可谁能把昨天还给她 那些没赶上的第一次 后来花多少钱也买不到",
    answer: "今天我在校门口等她", bridge: "我拨通了电话 爸你明天有空吗 我们三个一起 补拍一张全家福",
    end: "这回谁都没有缺席", small: "爸还没下班 轮到她等我 一起拍照 一起回家", tiny: "夜班 等我 拍照 回家了",
  },
};
export function localSongLyrics(slots: LyricSlot[], intent: string, context: Context) {
  const themes: [RegExp, typeof stories.plain][] = [
    [/分手|前任|失恋|分开|遗憾的爱/, stories.breakup],
    [/加班|夜班|通勤|末班车|打工|返工|城市生活|父亲|爸爸/, stories.city],
    [/离别|远方|远行|离家|返乡|旅途|车站|故乡|想家|思念|想念/, stories.distance],
    [/雨|雪/, stories.rain],
    [/母亲|妈妈|温暖|家人|照顾|亲情/, stories.warm],
    [/成长|岁月|人生|和解|理想|梦想|长大/, stories.plain],
    [/夜|失眠|孤独|独处/, stories.night],
    [/舞曲|跳舞|派对|蹦迪|律动/, stories.dance],
  ];
  const story = [intent, context.compositionIntent, context.scene, context.interpretation]
    .map(t => themes.find(([pattern]) => pattern.test(t ?? ""))?.[1]).find(Boolean) ?? stories.plain;
  const unique = distinctSlots(slots);
  const counters = new Map<string, number>();
  const result = new Map<string,string>();
  for (const slot of unique) {
    const capacity = syllables(slot);
    const chapter = slot.role === "verse" ? slot.section === 1 ? "first" : "second"
      : slot.role === "bridge" ? "bridge" : slot.role === "chorus" ? "hook" : "end";
    const index = counters.get(chapter) ?? 0;
    counters.set(chapter, index + 1);
    const position = chapter === "hook" ? Number(slot.id.split("-")[1]) - 1 : index;
    const chapterLines = story[chapter].split(" ");
    const count = slots.filter(s => s.role === slot.role && s.section === slot.section).length;
    // In short verses skip a middle couplet, keeping the change of perspective.
    const width = Math.min(chapterLines.length, count);
    const cut = chapter === "second" && width >= 4 ? Math.min(4, width-2)
      : chapter === "bridge" && width >= 2 ? 0 : width;
    const sourceIndex = position < cut || chapter === "hook" ? position : position + chapterLines.length - width;
    const options = [slot.id.includes("-answer") ? story.answer : chapterLines[sourceIndex]];
    if (chapter === "bridge" && width === 2 && story === stories.distance)
      options.unshift(["你说别折腾了", "却又问我几点到"][position]);
    if (slot.id.includes("-answer")) options.push(chapterLines[position]);
    const part = ["first", "second", "bridge", "end"].indexOf(chapter);
    if (part >= 0 && !index) options.push(story.small.split(" ")[part], story.tiny.split(" ")[part]);
    if (chapter === "hook" && !options.some(line => line && line.length <= capacity))
      options.push(story.small.split(" ")[position % 2 ? 3 : 0]);
    const line = options.find(t => t && t.length <= capacity && !knownLyric(t));
    result.set(slot.id, line ?? "");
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
  return explicit || (lines.length > 1 && !instruction.test(lines[0])) ? lines : [];
}
