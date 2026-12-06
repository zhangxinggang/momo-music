import test from "node:test";
import assert from "node:assert/strict";
import { newWork, alignLyricLines } from "./index.ts";
import { songLyricPrompt } from "./lyrics.ts";
import { polishLyricPrompt } from "./lyric-score.ts";
import { draftProsody, workProsody } from "./lyric-prosody.ts";
import { draftLines, initialTitle, parseTitleIdeas, recommendTitles, scoreLines, titlePrompt } from "./song-title.ts";
import { lyricReview } from "./lyric-review.ts";

const input = prompt => JSON.parse(prompt.split("\n").at(-1));
const notes = (...pitches) => pitches.map((pitch, i) => ({
  id: String(i), beat: i, pitch, length: 1, track: "solo", velocity: 0.8,
}));

test("title choices use chorus anchors, ignore normalized library collisions and preserve an explicit name", () => {
  const work = newWork();
  work.notes = notes(61,62,63,64,65,66,67,68);
  work.sections = [{role:"chorus",start:4,end:8}];
  work.words = alignLyricLines(["旧车站旁","等雨停下"],work.notes);
  const copy = structuredClone(work);
  const lines = scoreLines(work);
  const result = recommendTitles(lines);
  assert.equal(result.hook,"等雨停下");
  assert.equal(initialTitle(work.title,result.candidates),"等雨停下");
  assert.equal(initialTitle("手写标题",result.candidates),"手写标题");
  const other = recommendTitles(lines,["《等 雨停下》"]);
  assert.equal(other.candidates[0].title,"旧车站旁");
  assert.deepEqual(work,copy);
  assert.deepEqual(recommendTitles(draftLines("  \n，？！")).candidates,[]);
  assert.equal(initialTitle(work.title,[]),work.title);
});

test("AI title candidates are bounded, deduplicated, validated and grounded where possible", () => {
  const lines = draftLines("天光之前\n石阶上的纸船\n天光之前");
  const prompt = input(titlePrompt(lines,true,["旧标题"]));
  assert.equal(prompt.hook,"天光之前");
  assert.equal(prompt.language,"粤语");
  assert.ok(prompt.rules.length);
  const ideas = parseTitleIdeas(JSON.stringify({titles:[
    {title:"《纸船》",reason:"阶上的物件"}, {title:"纸船！",reason:"同名"},
    {title:"石阶",reason:"具体场景"}, {title:"<html>",reason:"无效"},null,{title:"空白"},
  ]}));
  assert.equal(ideas.length,3);
  const { candidates } = recommendTitles(lines,["石阶"],ideas);
  assert.equal(candidates[0].title,"纸船");
  assert.equal(candidates[0].source,"石阶上的纸船");
  assert.equal(candidates.filter(c=>c.title.startsWith("纸船")).length,1);
  assert.ok(!candidates.some(c=>c.title==="石阶"));
  assert.throws(()=>parseTitleIdeas("broken"),SyntaxError);
  const many = recommendTitles(Array.from({length:30},(_,i)=>({text:"巷口第"+i+"盏灯"}))).candidates;
  assert.equal(many.length,15);
  assert.ok(many.every(c=>c.score >= 0 && c.score <= 100));
  assert.ok(!recommendTitles(draftLines("我把耳机分你一边")).candidates.some(c=>c.title==="你一边"));
});

test("review uses real melismas, respects Cantonese tone contrast and does not change anchors", () => {
  const work = newWork();
  work.notes = notes(62,68,69,62);
  work.words = [{text:"去\n",notes:["0","1"]},{text:"天",notes:["3"]},{text:"地",notes:["2"]}];
  const copy = structuredClone(work);
  assert.match(workProsody(work)[0].issues.join(" "), /拖腔/);
  assert.match(workProsody(work,true).find(row=>row.line===2).issues.join(" "),/粤语/);
  assert.deepEqual(work,copy);
  const dense = notes(64,65,66,67,68).map(n=>({...n,beat:n.beat/4,length:0.25}));
  assert.match(draftProsody([{id:"v",notes:dense}],new Map([["v","水面一层冰"]]),120).join(" "),/密集/);
});

test("breathing follows pauses between notes, even across line breaks", () => {
  const work = newWork();
  work.bpm = 60;
  work.notes = notes(...Array(10).fill(60));
  work.words = alignLyricLines(["旧街多了一","家卖花的店"],work.notes);
  assert.match(workProsody(work).find(r=>r.line===2).issues.join(" "),/换气/);
  work.notes[4].length = 0.7;
  assert.doesNotMatch(JSON.stringify(workProsody(work)),/换气/);
});

test("review is scoped to revisions, duet and rap instructions honor the brief and original slot keys", () => {
  const slots=[{ id:"chorus-1", notes:notes(72,65,63,62), role:"chorus", section:1 }];
  const ctx={ bpm:80,key:"C" };
  const first = input(songLyricPrompt(slots,"男女对唱",ctx));
  assert.ok(first.guides.hook.length && first.guides.prosody.length && first.guides.style.length);
  assert.ok(!first.guides.review);
  const revision=input(songLyricPrompt(slots,"",ctx,{draft:new Map([["chorus-1","的确下雨"]])}));
  assert.ok(revision.guides.review.length);
  assert.match(revision.review.notes.join(" "),/chorus-1.*长音/);
  assert.deepEqual(first.phrases,revision.phrases);
  assert.equal(input(polishLyricPrompt("我想回家","自由体说唱","")).guides.style,undefined);
  assert.ok(input(polishLyricPrompt("我想回家","说唱","")).guides.style.length);
  assert.ok(input(polishLyricPrompt("我想回家","","生日纪念")).guides.style.length);
  const verse=["再唱一场","穿过风浪"].map((text,i)=>({text,id:"v"+i,section:1,role:"verse"}));
  assert.match(lyricReview(verse,"说唱").notes.join(" "),/单押/);
  assert.doesNotMatch(lyricReview(verse,"说唱不要押韵").notes.join(" "),/单押/);
});
