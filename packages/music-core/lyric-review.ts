import { endRhyme } from "#rhyme";

type Line = { id: string; text: string; section: number; role: string };

export function freeVerse(intent: string) {
  return /不(?:必|用|要|需|需要|强求|强制)?押韵|无需押韵|自由[体诗]|散文/.test(intent);
}

// Heuristics are editing suggestions only. An intentional silence or unrhymed
// line must never invalidate an otherwise singable song.
export function lyricReview(input: Line[], intent: string, cantonese = false) {
  const lines = input.map(l => ({ ...l, text: l.text.replace(/[^\p{Script=Han}]/gu,"") })).filter(l => l.text);
  const notes: string[] = [];
  const verse = lines.filter(l => l.role === "verse");
  const hook = lines.filter(l => l.role === "chorus");
  const first = verse.filter(l => l.section === verse[0].section);
  const later = verse.filter(l => l.section > verse[0].section);
  const repeated = later.filter(l => first.some(a => a.text === l.text));
  if (repeated.length >= 2 && repeated.length * 2 >= later.length)
    notes.push("第二次叙述有多行原样重复。保留一次呼应，试让 " + repeated.at(-1)!.id + " 说出上次没有看见的事实，或写出旧选择带来的新后果。");
  const fragments = verse.find((line,i) => {
    const run = verse.slice(i,i+4);
    return run.length === 4 && run.every(row => row.section === line.section && row.text.length <= 5);
  });
  if (fragments && !/短句|极简|说唱|口号/.test(intent))
    notes.push("从 " + fragments.id + " 开始短句连排。让前一句的动作在下一句产生意外后果。容量允许时合并一组碎片，保留一句短回应。");
  const abstract = lines.filter(l => /人生|命运|时光|永远|孤独|寂寞|悲伤|想念|思念|爱你|心痛|梦想|未来|遗憾/.test(l.text)
    && !/声|响|灯|雨|衣|手|风|凉|烫|闻|香|苦|咸|窗|门|脸|眼|影|雪/.test(l.text));
  if (abstract.length >= 2)
    notes.push("检查" + abstract.slice(0,3).map(l=>l.id).join("、") + "。保留最有力量的直说，试把另一处换成角色听到或碰到的东西和下意识动作。");
  if (first.length && later.length) {
    const changed = later.find(l => first.some(a => a.text.slice(0,2) === l.text.slice(0,2) && a.text !== l.text));
    notes.push(changed ? "检查 " + changed.id + " 的相似起句能否让人听出关系或态度已经改变。"
      : "对照 " + first[0].id + " 和 " + later[0].id + "。试让同一件物品或同一句话换个人使用，补足前后差别。");
  }
  const finalHook = hook.find(l=>l.id.includes("-answer"));
  if (finalHook && hook.some(l=>l.id!==finalHook.id && l.text===finalHook.text))
    notes.push(finalHook.id + " 还在复述旧句。保留副歌开头，把这行写成一次有代价的决定或新的理解。");
  const end = lines.at(-1);
  if (end && /终于明白|这就是人生|学会了|珍惜眼前|一切都会|总会过去/.test(end.text))
    notes.push(end.id + " 有总结语气，试着停在那个能让听众自己得出结论的细节。");
  const pairs: [Line, Line][] = [];
  for (const [i, line] of hook.entries()) {
    const previous = hook.slice(0,i).filter(l=>l.section===line.section || line.id.includes("-answer"));
    const partner = previous.at(-2) ?? previous.at(-1);
    if (partner) pairs.push([partner, line]);
  }
  const free = freeVerse(intent);
  const rhyme = (line: Line) => endRhyme(line.text, cantonese);
  if (!free && /说唱|嘻哈|rap\b|hip[- ]?hop/i.test(intent)) {
    const chain = verse.filter(line => [...line.text].length >= 4).map(line => ({
      ...line, last: rhyme(line), before: endRhyme([...line.text].slice(0,-1).join(""), cantonese),
    }));
    const single = chain.find((b,i) => {
      const a = chain[i-1];
      return a && a.section === b.section && a.last && a.last === b.last && a.before && b.before && a.before !== b.before;
    });
    if (single) notes.push(single.id+" 与前句尾韵相合，可尝试让倒数第二个字也呼应，读不顺就保留单押。");
  }
  if (!free && pairs.length && !pairs.some(([a,b]) =>
    a.text.at(-1)!==b.text.at(-1) && rhyme(a) && rhyme(a)===rhyme(b))) {
    const [a,b]=pairs.at(-1)!;
    notes.push("可试把 " + b.id + " 的落音与 " + a.id + " 的「" + a.text.at(-1) + "」呼应，换一个尾字，语意优先。");
  }
  const endings = free ? [] : hook.map(l=>[l.id,l.text.at(-1),rhyme(l)]);
  return { notes, endings };
}
