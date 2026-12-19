import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { newMoodWork, composeMoodScore, moodPrompt, planMoodScore } from "./mood.ts";
import { composeLyricScore, planLyricScore, lyricScorePrompt } from "./lyric-score.ts";
import { fitSongLyrics, planLyrics, localSongLyrics, songLyricPrompt } from "./lyrics.ts";
import { arrange, backingFor, mixGain, parts, newBand } from "./arrangement.ts";
import { voiceMetadata } from "./voice-reference.ts";
import { singingSegments } from "./singing.ts";
import { exportMidi } from "../../apps/desktop/src/score-files.ts";
const { parseMidi } = createRequire(new URL("../../apps/desktop/package.json", import.meta.url))("midi-file");

function song(tempo = 98, duration = 30) {
  const work = newMoodWork("acoustic_piano");
  work.mood.durationSeconds = duration;
  const score = composeMoodScore(work.mood, work.tracks[0].id, tempo + " BPM");
  Object.assign(work, score);
  const slots = planLyrics(work.notes, work.sections);
  work.words = fitSongLyrics(slots, localSongLyrics(slots, "思念", work)).words;
  return work;
}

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

test("chart reference applies to both generators, respects requested tempo and preserves supplied lyrics",()=>{
  const w=newMoodWork("acoustic_piano"), d=w.mood;
  d.style="dance";
  const original=planMoodScore(d,"");
  d.pop={strength:100,seed:1};
  const plan=planMoodScore(d,"");
  assert.ok(!original.pop);
  assert.equal(plan.pop.bpm,128);
  assert.equal(planMoodScore(d,"91 BPM").bpm,91);
  assert.equal(composeMoodScore(d,"t","D 小调").key,"D 小调");
  assert.match(moodPrompt(d,"","钢琴",false,plan),/参考强度/);
  const score=composeMoodScore(d,"t","",plan);
  const slots=planLyrics(score.notes,score.sections,{timeline:[],beats:score.bars*4,pop:plan.pop});
  assert.match(songLyricPrompt(slots,"",{bpm:128,key:score.key,pop:plan.pop}),/参考强度/);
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
  const {parseSongLyrics}=await import("./lyrics.ts");
  const w=song(110,180);
  const slots=planLyrics(w.notes,w.sections);
  const map=localSongLyrics(slots,"深夜",w);
  const lines=[...map].map(([slot,text],i)=>({slot,text:slot.startsWith("verse")?"只剩"+String.fromCharCode(0x4e00+i):text}));
  assert.throws(()=>parseSongLyrics(JSON.stringify({lines}),slots),/碎句/);
});
