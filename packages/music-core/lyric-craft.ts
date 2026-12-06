import skill, { forms, guides } from "#lyric-skill";
import { freeVerse } from "#lyric-review";

// Adapt YoVoice's form catalogue to the caller's score instead of emitting model tags.
const catalogue = new Map<string,string>();
for (const line of forms.split(/\r?\n/)) {
  const [,name,order] = line.split("|").map((v:string)=>v.trim());
  if (order && order.includes(",")) catalogue.set(name,order);
}
export function lyricForm(brief: string, seed = 0) {
  const choices: [RegExp,string][] = [
    [/呐喊|热血|摇滚|燃|体育|合唱/, "Chant / anthem"],
    [/嘻哈|说唱|rap/i,"Hip-hop"],
    [/舞曲|电音|disco/i,"Post-chorus hook"],
    [/老歌|爵士|jazz/i,"AABA (32-bar)"],
    [/民谣|叙事|乡村/,"Verse-refrain"],
    [/电影|戏剧/,"Through-composed"],
    [/抒情|催泪|离别|伤心/,"Ballad with climax"]
  ];
  const options = ["Pop with lift","Ballad with climax","Verse-refrain","Post-chorus hook","AABA (32-bar)"];
  const name = choices.find(([re])=>re.test(brief))?.[1] ?? options[Math.abs(Math.trunc(seed))%options.length];
  return {name, order:catalogue.get(name), guidance:"把曲式作为情感发展参考。以谱面已有段落、音节和原词为准。先确定人声何时进入、哪一段抽掉乐器、哪一个词是高潮，歌词中不写段名和演出指令。"};
}

// The desktop bundle and the Node batch runner read the same editable skill.
const rules = (source: string) => source.split(/\r?\n/).filter(line => line.startsWith("- ")).map(line => line.slice(2));
export const lyricCraft = rules(skill);
export const titleCraft = rules(guides.title);
const hook = rules(guides.hook), prosody = rules(guides.prosody), review = rules(guides.review);

export function writingGuides(brief: string, editing = false) {
  const style: string[] = [];
  if (/对唱|男女合唱|二重唱|duet/i.test(brief)) style.push(...rules(guides.duet));
  if (/说唱|嘻哈|rap\b|hip[- ]?hop/i.test(brief) && !freeVerse(brief)) style.push(...rules(guides.rap));
  if (/故事|经历|送给|纪念|司歌|团队|生日|婚礼|定制/.test(brief)) style.push(...rules(guides.story));
  return { hook, prosody, ...(editing && { review }), ...(style.length && { style }) };
}
