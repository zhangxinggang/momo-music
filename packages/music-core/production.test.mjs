import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { wordPrompt } from "./index.ts";
import { endRhyme } from "./rhyme.ts";
import { createRequire } from "node:module";
import { newMoodWork, composeMoodScore, moodPrompt, planMoodScore } from "./mood.ts";
import { composeLyricScore, planLyricScore, lyricScorePrompt, polishLyricPrompt } from "./lyric-score.ts";
import { fitSongLyrics, planLyrics, localSongLyrics, songLyricPrompt, parseSongLyrics, suppliedLyricLines } from "./lyrics.ts";
import { arrange, arrangementForSave, backingFor, mixGain, parts, newBand } from "./arrangement.ts";
import { lyricForm } from "./lyric-craft.ts";
import { voiceMetadata } from "./voice-reference.ts";
import { singingSegments } from "./singing.ts";
import { chart } from "./chart-profile.ts";
import { chartDate, coverage, profileFor } from "./pop.ts";
import { exportMidi } from "../../apps/desktop/src/score-files.ts";
import { singerPreferences, singerOptions, withRecommendedLevels } from "../../apps/desktop/src/singer-preferences.ts";
const { parseMidi } = createRequire(new URL("../../apps/desktop/package.json", import.meta.url))("midi-file");

test("old default mix upgrades once, custom settings remain and reset keeps the voice",()=>{
  const old={voice:"male",steps:8,guidance:1.5,vocalLevel:85,accompanimentLevel:40,precision:"q8"};
  const migrated=singerPreferences(old);
  assert.deepEqual([singerOptions(migrated).steps,migrated.guidance,migrated.accompanimentLevel],[16,3,56]);
  assert.equal(migrated.voice,"male");
  assert.equal(migrated.autoMix,true);
  assert.equal(singerPreferences({...migrated,autoMix:false}).autoMix,false);
  assert.equal(singerPreferences({...migrated,...old}).steps,8);
  assert.equal(singerPreferences({...old,accompanimentLevel:0}).accompanimentLevel,0);
  const custom=singerPreferences({...old,cantonese:true,register:"custom",pitchShift:-3,accompanimentLevel:73});
  assert.equal(custom.steps,8);
  assert.equal(custom.accompanimentLevel,73);
  assert.deepEqual(withRecommendedLevels(custom),{...custom,steps:16,guidance:3,accompanimentLevel:56});
  assert.equal(singerPreferences({...custom,voice:"qixuan"}).cantonese,false);
});

function song(tempo = 98, duration = 30) {
  const work = newMoodWork("acoustic_piano");
  work.mood.durationSeconds = duration;
  const score = composeMoodScore(work.mood, work.tracks[0].id, tempo + " BPM");
  Object.assign(work, score);
  const slots = planLyrics(work.notes, work.sections);
  work.words = fitSongLyrics(slots, localSongLyrics(slots, "思念", work)).words;
  return work;
}

test("YoVoice song forms are available for initial lyrics, rewrites and melody fitting", () => {
  const forms = ["摇滚","说唱","电音","爵士","叙事","电影","离别","流行"].map(s=>lyricForm(s));
  assert.equal(new Set(forms.map(f=>f.name)).size,8);
  assert.ok(forms.every(f=>f.order?.includes(",")));
  assert.equal(forms[0].order,"Intro, Chorus, Verse, Chorus, Chorus");
  assert.equal(new Set(Array.from({length:5},(_,i)=>lyricForm("",i).order)).size,5);
  const w=song(), slots=planLyrics(w.notes,w.sections);
  const ctx={key:w.key,bpm:w.bpm,scene:"爵士"};
  const requests=[wordPrompt(w.notes,"",ctx),songLyricPrompt(slots,"",ctx),
    songLyricPrompt(slots,"",ctx,{issue:"重写"}),polishLyricPrompt("海风吹来","","爵士")];
  for(const p of requests) assert.equal(JSON.parse(p.split("\n").at(-1)).formGuide.order,"Verse, Verse, Bridge, Verse");
});

test("saving custom instrumentation preserves fills and maps the sounds to MIDI",()=>{
  const w=song(), band=w.mood.band;
  const original=w.arrangement=arrange(w);
  original.events[0].velocity=.123;
  w.mood.instrument="harmonica";
  band.sounds={chords:"electric_piano_2",strings:"orchestral_harp"};
  band.mix.drums.level=62;
  assert.equal(arrangementForSave(w),original);
  const midi=parseMidi(exportMidi(w,[]));
  assert.deepEqual(midi.tracks.slice(1).map(t=>t.find(e=>e.type==="programChange").programNumber),[22,0,32,5,46]);
  band.seed++;
  assert.deepEqual(arrangementForSave(w),arrange(w));
  assert.notEqual(arrangementForSave(w),original);
});

test("band parts respect fractional final bars at all target tempos and round trip in MIDI", () => {
  for (const bpm of [60,98,128,170]) {
    const work = song(bpm, 181);
    work.arrangement = arrange(work);
    assert.deepEqual(new Set(work.arrangement.events.map(n=>n.part)), new Set(parts));
    for (const n of work.arrangement.events) {
      assert.ok(n.length > 0 && n.beat >= 0 && n.beat+n.length<=work.bars*4+.00001);
      assert.ok(Number.isInteger(n.pitch) && n.pitch > 0 && n.pitch < 128);
    }
    const midi = parseMidi(exportMidi(work, []));
    assert.equal(midi.tracks.length, 6);
    const percussion = midi.tracks[2].filter(e=>e.type==="noteOn");
    assert.ok(percussion.length && percussion.every(e=>e.channel===9));
    assert.deepEqual(arrange(JSON.parse(JSON.stringify(work))),work.arrangement);
  }
});

test("rearranging never edits melody, word IDs or vocals, and respects chord locks and live mix",()=>{
  const w=song(120);
  w.mood.snapshot={instrument:w.mood.instrument,interpretation:""};
  w.vocal={id:"take",durationMs:30000,voiceName:"test"};
  const before=singingSegments(w);
  const band=w.mood.band;
  w.key="C 大调";
  band.locks[0]=3;
  const a=arrange(w);
  assert.equal(a.chords[0],"F");
  band.mix.drums.solo=true;
  assert.equal(mixGain(band,"bass"),0);
  assert.ok(mixGain(band,"drums")>0);
  band.mix.drums.mute=true;
  assert.equal(mixGain(band,"drums"),0);
  assert.deepEqual(arrange(w),a);
  band.seed++;
  const b=arrange(w);
  assert.notDeepEqual(b.events,a.events);
  assert.equal(b.chords[0],"F");
  assert.deepEqual(singingSegments(w),before);
  assert.equal(w.vocal.id,"take");
  band.mode="off";
  assert.equal(backingFor(w),undefined);
  delete w.mood.band;
  w.mood.rhythmSection=true;
  assert.equal(backingFor(w).arrangement,undefined);
});

test("percussion follows lyric onsets, ignores weak words, and avoids a fill over a pickup",()=>{
  const w=song(120,2);
  w.mood.band=newBand("rhythm");
  w.notes=[0,1.5,2,3.5].map((beat,i)=>({beat,id:String(i),pitch:60,track:"t",velocity:.5,length:.5}));
  w.words=[{notes:["1","2"],text:"灯"},{notes:["3"],text:"了"}];
  const hits=()=>arrange(w).events.filter(n=>n.part==="drums");
  assert.ok(hits().some(n=>n.pitch===36 && n.beat===1.5));
  assert.ok(!hits().some(n=>n.pitch===45));
  w.words[0].text="的";
  assert.ok(!hits().some(n=>n.pitch===36 && n.beat===1.5));
});

test("the studio uses the January top 50, retaining the separate December lyric index",()=>{
  const archive = name => JSON.parse(readFileSync(new URL("../../docs/architecture/"+name, import.meta.url),"utf8"));
  const profile = archive("douyin-hot50-20270101.profile.json");
  assert.equal(chart.capturedAt,profile.chart.captured_at);
  assert.equal(chartDate,"2027-01-01");
  for (const [field, expected] of Object.entries({
    bpm:profile.bpm, phrase:profile.marker_beats, units:profile.vocal_only.chinese_characters,
    refrain:profile.vocal_only.repeated_characters, verse:profile.vocal_only.other_characters,
  })) assert.deepEqual(coverage[field],{count:expected.n,quartiles:expected.quartiles});
  assert.equal(coverage.bpm.count,50);
  assert.deepEqual(coverage.span,{count:4,quartiles:[]});
  assert.equal(coverage.stepRatio.count,0);
  assert.equal(coverage.onsets.count,0);
  assert.deepEqual(chart.melodies,[]);
  const previous = archive("douyin-hot50-20261219.lyric-features.json");
  assert.equal(chart.lyricIndex.date,previous.date);
  assert.equal(chart.lyricIndex.recordings,previous.recordings);
  assert.equal(chart.lyricIndex.windows,1432);
  assert.deepEqual(chart.lines,previous.windows);
  for (const [style,bpm] of [["ballad",69],["pop",102],["dance",129]]) {
    const params=profileFor({style,pop:{strength:75,seed:1}});
    assert.equal(params.date,chartDate);
    assert.equal(params.bpm,bpm);
    assert.equal(params.range,12);
    assert.equal(params.measuredTimbre,false);
  }
});

test("chart reference applies to both generators, respects requested tempo and preserves supplied lyrics",()=>{
  const w=newMoodWork("acoustic_piano"), d=w.mood;
  d.style="dance";
  const original=planMoodScore(d,"");
  d.pop={strength:100,seed:1};
  const plan=planMoodScore(d,"");
  assert.ok(!original.pop);
  assert.equal(plan.pop.bpm,129);
  assert.equal(planMoodScore(d,"91 BPM").bpm,91);
  assert.equal(composeMoodScore(d,"t","D 小调").key,"D 小调");
  assert.match(moodPrompt(d,"","钢琴",false,plan),/参考强度/);
  const score=composeMoodScore(d,"t","",plan);
  const slots=planLyrics(score.notes,score.sections,{timeline:[],beats:score.bars*4,pop:plan.pop});
  assert.match(songLyricPrompt(slots,"",{bpm:plan.pop.bpm,key:score.key,pop:plan.pop}),/参考强度/);
  const text="街边还亮着灯\n\n等你一起回家";
  const lyricPlan=planLyricScore(d,text,"");
  assert.match(lyricScorePrompt(lyricPlan,"",""),/参考强度/);
  const result=composeLyricScore(lyricPlan,"t");
  assert.equal(result.words.map(w=>w.text).join(""),text.replace("\n\n","\n"));
  assert.ok(result.words.every(w=>result.notes.some(n=>n.id===w.notes[0])));
  d.pop.seed++;
  assert.notDeepEqual(composeMoodScore(d,"t","").notes.map(n=>n.pitch),score.notes.map(n=>n.pitch));
});

test("a corrected Mandarin recording produces aligned 20ms SoulX tokens including rests and melisma",()=>{
  const f0=Array.from({length:200},(_,i)=>i<15||i>=185?0:i<65?220:330);
  const input={f0,energy:f0.map(n=>n?1:0),times:[.2,2],text:"你好"};
  for(const lyrics of ["你好","你好吗"]) {
    const [ref]=voiceMetadata(input,lyrics);
    assert.deepEqual(ref.time,[0,4000]);
    const tokens=ref.phoneme.split(" ").length;
    for(const name of ["duration","text","note_type","note_pitch"]) assert.equal(ref[name].split(" ").length,tokens);
    assert.equal(ref.note_type.split(" ").filter(n=>n==="2").length,lyrics.length);
    assert.ok(ref.note_type.includes("1"));
    assert.ok(Math.abs(ref.duration.split(" ").reduce((sum,n)=>sum+Number(n),0)-4)<1e-6);
  }
  assert.throws(()=>voiceMetadata(input,""));
  assert.throws(()=>voiceMetadata(input,"abc"));
});


test("chart phrasing keeps complete lines under a tense mood, answers the hook and leaves a tail", () => {
  const w=newMoodWork("acoustic_piano");
  w.mood.pop={strength:75,seed:1};
  const intent="远行后第一次回家";
  const plan=planMoodScore(w.mood,intent);
  Object.assign(w,composeMoodScore(w.mood,"lead",intent,plan));
  const slots=planLyrics(w.notes,w.sections,{timeline:[{start:0,end:1,category:"焦虑",from:.5,to:.5}],beats:w.bars*4,pop:plan.pop});
  const lines=localSongLyrics(slots,intent,{...w,pop:plan.pop});
  const lyric=fitSongLyrics(slots,lines);
  assert.ok(lyric.lines.filter(t=>t.length>=7 && t.length<=11).length/lyric.lines.length>.75);
  assert.ok(lyric.lines.every(t=>!t.includes("我攥紧了衣角")));
  assert.equal(lyric.lines.filter(t=>t==="我把远方走成了日常").length,3);
  assert.equal(lyric.lines.filter(t=>t==="这次我赶在饭前到").length,1);
  assert.equal(lyric.lines.at(-1),"这回换我来敲门");
  for (const s of slots) assert.ok(lines.get(s.id).length <= s.notes.length);
  w.words=lyric.words;
  assert.equal(w.notes.at(-1).beat+w.notes.at(-1).length,w.bars*4-1);
  const tail=arrange(w);
  assert.equal(tail.chords.at(-1),"Am");
  assert.ok(!tail.events.some(n=>n.part==="drums" && n.beat>=w.bars*4-4));
  assert.ok(singingSegments(w).at(-1).time[1] < 179000);
});

test("review rejects disconnected fragments even when every line fits the score", async () => {
  const w=song(110,180);
  const slots=planLyrics(w.notes,w.sections);
  const map=localSongLyrics(slots,"深夜",w);
  const lines=[...map].map(([slot,text],i)=>({slot,text:slot.startsWith("verse")?"只剩"+String.fromCharCode(0x4e00+i):text}));
  assert.throws(()=>parseSongLyrics(JSON.stringify({lines}),slots),/碎句/);
});

test("all writing and editing requests use the skill file, keeping explicit lyrics separate from briefs", () => {
  const skill = readFileSync(new URL("../../.agents/skills/momo-lyrics/SKILL.md", import.meta.url), "utf8");
  const rules = skill.split(/\r?\n/).filter(s=>s.startsWith("- ")).map(s=>s.slice(2));
  assert.ok(rules.length && rules.some(rule=>rule.includes("感官")));
  const w = song();
  const slots = planLyrics(w.notes, w.sections);
  const ctx = {bpm:w.bpm, key:w.key};
  const requests = [wordPrompt(w.notes,"",ctx),songLyricPrompt(slots,"",ctx),
    songLyricPrompt(slots,"",ctx,{issue:"重写"}),polishLyricPrompt("纸上有一行字\n我却看不清","","")];
  for (const prompt of requests) assert.deepEqual(JSON.parse(prompt.split("\n").at(-1)).craft, rules);
  const brief = "第一段写雪天车厢\n副歌用反问";
  assert.deepEqual(suppliedLyricLines(brief),[]);
  assert.deepEqual(suppliedLyricLines("歌词原文："+brief),brief.split("\n"));
  assert.deepEqual(suppliedLyricLines("走出人海\n走进春天"),["走出人海","走进春天"]);
});

test("review locates flat lines, unchanged final chorus and didactic endings without forcing rhyme", () => {
  const work = song(96,180);
  const slots = planLyrics(work.notes,work.sections);
  const draft = new Map(slots.map(s=>[s.id,s.role==="chorus"?"听见你的声音":s.role==="outro"?"这就是人生":"无尽的想念"]));
  const review = intent => JSON.parse(songLyricPrompt(slots,intent,{key:work.key,bpm:96},{draft}).split("\n").at(-1)).review;
  const {notes,endings}=review("");
  assert.match(notes.join(" "),/verse-/);
  assert.match(notes.join(" "),/chorus-\d+-answer/);
  assert.match(notes.join(" "),/outro-/);
  assert.ok(endings.length && notes.some(n=>n.includes("落音")));
  for (const brief of ["自由体","不需要押韵"]) {
    assert.deepEqual(review(brief).endings,[]);
    assert.ok(!review(brief).notes.some(n=>n.includes("落音")));
  }
  assert.equal(endRhyme("车窗。"),"ang");
  assert.equal(endRhyme("月光"),endRhyme("车窗"));
  assert.equal(endRhyme("那年"),endRhyme("再见"));
  assert.notEqual(endRhyme("想你"),endRhyme("夏天"));
});

test("offline scenes keep a change of perspective, a repeatable hook and a singable final reply", () => {
  const w = newMoodWork("acoustic_piano");
  w.mood.pop={strength:75,seed:1};
  for(const [theme,setup,turn] of [["雪天末班车上的思念","半张笑脸","邻座的小孩"],["陪父亲散步","我喊松手","他喊松手"],
    ["三十岁的人生焦虑","发薪水","晚香玉"],["想起妈妈","暗袋","怕走丢"]]) {
    const intent=theme+"，96 BPM";
    const plan=planMoodScore(w.mood,intent);
    const score=composeMoodScore(w.mood,"t",intent,plan);
    const ctx={bpm:score.bpm,key:score.key,pop:plan.pop};
    const slots=planLyrics(score.notes,score.sections,{timeline:[],beats:score.bars*4,pop:plan.pop});
    const map=localSongLyrics(slots,intent,ctx);
    const lines=[...map].map(([slot,text])=>({slot,text}));
    assert.deepEqual(parseSongLyrics(JSON.stringify({lines}),slots),map);
    const fitted=fitSongLyrics(slots,map);
    const story=fitted.lines.join("\n");
    assert.ok(story.includes(setup) && story.indexOf(turn)>story.indexOf(setup),theme);
    assert.ok(fitted.lines.filter(t=>t===map.get("chorus-1")).length>1);
    assert.ok(map.get("chorus-4-answer") && map.get("chorus-4-answer")!==map.get("chorus-4"));
    assert.ok(singingSegments({...score,words:fitted.words}).length);
    if (theme.includes("雪")) {
      assert.equal(endRhyme(map.get("chorus-1")),endRhyme(map.get("chorus-3")));
      assert.notDeepEqual(localSongLyrics(slots,intent,{...ctx,pop:{...ctx.pop,seed:2}}),map);
    }
  }
});

import { cantonesePhones, singingForVoice } from "./singing.ts";
import { curveHeight, moodCubics, moodTimeline, performanceCurve, phraseState, syncPerformanceCurve } from "./mood-curve.ts";
import { lyricReview } from "./lyric-review.ts";

test("lyric slots sample the drawn curve even with a single merged rising interval",()=>{
  const curve = [{x:0,y:0},{x:.45,y:.05},{x:.55,y:.85},{x:1,y:1}];
  const timeline = moodTimeline({curve});
  assert.equal(timeline.length,1);
  const path = moodCubics(curve);
  const span = phraseState(timeline,.45,.55,path)[0];
  assert.equal(span.low,.05);
  assert.equal(span.high,.85);
  const w=song(105,180);
  const slots=planLyrics(w.notes,w.sections,{curve,timeline,beats:w.bars*4});
  assert.ok(slots.length);
  for (const slot of slots) {
    const state=slot.moods[0];
    assert.equal(state.from,curveHeight(path,state.start));
    assert.equal(state.to,curveHeight(path,state.end));
  }
});

test("automatic curves cover lyric slots before writing and preserve manual edits",()=>{
  const w=song(105,180);
  w.mood.snapshot={instrument:w.mood.instrument,interpretation:""};
  const words=w.words;
  w.words=[];
  w.mood.curve=[];
  const starts=planLyrics(w.notes,w.sections).map(slot=>slot.notes[0].beat);
  syncPerformanceCurve(w,starts);
  assert.ok(w.mood.snapshot.autoCurve && w.mood.snapshot.timeline.length);
  assert.ok(starts.length && starts.every(t=>w.mood.curve.some(p=>Math.abs(p.x*w.bars*4-t)<1e-6)));
  w.words=words;
  syncPerformanceCurve(w);
  assert.deepEqual(w.mood.curve,performanceCurve(w));
  const hand=[{x:0,y:.25},{x:1,y:.9}];
  w.mood.curve=hand;
  w.mood.snapshot.autoCurve=false;
  syncPerformanceCurve(w,starts);
  assert.equal(w.mood.curve,hand);
});

test("Cantonese lyric review uses Jyutping finals, preserving checked endings",()=>{
  assert.equal(endRhyme("落葉",true),"ip");
  assert.equal(endRhyme("聽見",true),"in");
  const draft="副歌我想回家\n篱笆";
  const review=JSON.parse(polishLyricPrompt(draft,"","",true).split("\n").at(-1)).review;
  assert.deepEqual(review.endings.map(row=>row[2]),["aa","aa"]);
  const rows=["车进站","票折了","灯闪了","门开了"].map((text,i)=>({id:String(i),text,role:"verse",section:1}));
  const notes=lyricReview([...rows,...rows.map(row=>({...row,section:2}))],"").notes.join(" ");
  assert.match(notes,/短句连排/);
  assert.match(notes,/后果/);
  assert.doesNotMatch(lyricReview(rows,"极简短句").notes.join(" "),/短句连排/);
});

test("Cantonese changes the actual phonemes without changing timing or notes",()=>{
  assert.deepEqual(cantonesePhones("你好，我哋"),["yue_nei5","yue_hou2","yue_ngo5","yue_dei6"]);
  const w=song();
  const a=singingForVoice(w,{voice:"female",register:"auto"});
  const b=singingForVoice(w,{voice:"female",register:"auto",cantonese:true});
  assert.equal(a.length,b.length);
  b.forEach((s,i)=>{
    assert.equal(s.language,"Cantonese");
    assert.match(s.phoneme,/yue_/);
    assert.doesNotMatch(s.phoneme,/zh_/);
    assert.deepEqual(s.time,a[i].time);
    assert.equal(s.duration,a[i].duration);
    assert.equal(s.note_pitch,a[i].note_pitch);
  });
  assert.throws(()=>singingForVoice(w,{voice:"qixuan",register:"auto",cantonese:true}),/普通话/);
});

test("state labels are clipped to sung spans and analysed curves retain line anchors",()=>{
  const cut=phraseState([{from:0,to:1,start:0,end:1,high:1,low:0}],.25,.5);
  assert.deepEqual(cut,[{start:.25,end:.5,from:.25,to:.5,low:.25,high:.5}]);
  const w=song(105,180);
  const points=performanceCurve(w);
  assert.ok(points.every((p,i)=>p.y<=1 && p.y>=0 && (!i || p.x>points[i-1].x)));
  for(const [i,word] of w.words.entries()){
    if(i && !w.words[i-1].text.includes("\n"))continue;
    const n=w.notes.find(n=>n.id===word.notes[0]);
    assert.ok(points.some(p=>Math.abs(p.x*w.bars*4-n.beat)<1e-6));
  }
});
