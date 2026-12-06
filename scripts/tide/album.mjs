import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {workUnitCues} from "../../packages/music-core/lyric-timing.ts";
import {exportMidi} from "../../apps/desktop/src/score-files.ts";
import {vocalMusicXml} from "../../apps/desktop/src/vocal-xml.ts";
import {knownLyric} from "../../packages/music-core/pop.ts";
import {instruments} from "../../packages/audio-engine/instruments.ts";
const {parseMidi}=createRequire(new URL("../../apps/desktop/package.json",import.meta.url))("midi-file");
const root=process.env.MOMO_ALBUM || "outputs/tide";
const two=n=>String(n).padStart(2,"0");
const stamp=s=>two(Math.floor(s/60))+":"+two(Math.floor(s%60));
const read=file=>JSON.parse(fs.readFileSync(file,"utf8"));
const tracks=[],hooks=new Set(),titles=new Set(),themes=new Set();
const voices=new Set(),speakers=new Set(),forms=new Set(),bands=new Set(),takes=new Set();
const instrumentNames=new Map(instruments.map(i=>[i.id,i.name]));
const stats=[];
for(let n=1;n<=20;n++){
 const id=two(n),dir=path.join(root,id),file=f=>path.join(dir,f);
 if(process.argv.includes("--partial")&&!fs.existsSync(file("playback.json")))continue;
 const w=read(file("studio.json")),p=read(file("playback.json"));
 const direction=read(file("direction.json"));
 const sounds=[w.mood.instrument,w.mood.band.sounds.chords,w.mood.band.sounds.strings].map(id=>{
   assert.ok(instrumentNames.has(id), "Unknown instrument "+id);
   return instrumentNames.get(id);
 });
 voices.add(w.vocal.voiceName);
 speakers.add(direction.sid);
 forms.add(direction.form);
 bands.add(sounds.join("/"));
 takes.add(w.vocal.id);
 const secs=w.bars*240/w.bpm;
 assert.equal(p.take,w.vocal.id);
 assert.equal(p.events,w.notes.length+w.arrangement.events.length+1);
 assert.equal(p.vocals.length,1);
 assert.ok(Math.abs(p.vocals[0][3]-secs)<.001);
 assert.ok(p.peak<1 && p.rms>.02 && p.last>secs-4);
 const notes=new Map(w.notes.map(n=>[n.id,n]));
 const lines=[];
 let text="",start=0;
 for(const word of w.words){
   if(!text)start=notes.get(word.notes[0]).beat*60/w.bpm;
   text+=word.text.trim();
   if(word.text.includes("\n")||word===w.words.at(-1)){
     assert.ok(!knownLyric(text));
     const end=notes.get(word.notes.at(-1));
     lines.push([+start.toFixed(3),text,+((end.beat+end.length)*60/w.bpm).toFixed(3)]);
     text="";
   }
 }
 assert.equal(lines.map(l=>l[1]).join("\n"),w.mood.lyricDraft.replaceAll("\n\n","\n"));
 const choruses=w.sections.filter(s=>s.role==="chorus");
 const chorus=s=>w.notes.filter(n=>n.beat>=s.start&&n.beat<s.end).map(n=>[n.pitch,n.beat-s.start,n.length]);
 assert.ok(choruses.length>=2);
 const melody=chorus(choruses[0]);


 hooks.add(melody.slice(1,15).map(([pitch],i)=>pitch-melody[i][0]).join(","));
 const theme=w.mood.scene.split(" · ")[0];
 titles.add(w.title);themes.add(theme);
 const midi=exportMidi(w,workUnitCues(w));
 const parsed=parseMidi(midi);
 assert.equal(parsed.tracks.length,6);
 assert.equal(parsed.tracks.flat().filter(e=>e.type==="noteOn").length,p.events-1);
 fs.writeFileSync(file("乐队.mid"),midi);
 fs.writeFileSync(file("主旋律.musicxml"),vocalMusicXml(w));
 fs.writeFileSync(file("歌词.lrc"),"[ti:"+w.title+"]\n"+lines.map(([at,t])=>"["+stamp(at)+"."+two(Math.floor(100*at)%100)+"]"+t).join("\n")+"\n");
 const wav=fs.readFileSync(file("完整混音.wav"));
 assert.equal(wav.readUInt32LE(24),24000);
 assert.equal(wav.readUInt16LE(22),2);
 assert.equal(wav.length,44+4*p.n);
 let min=1,peak=0;
 for(let i=44;i<wav.length;i+=96000){
   let power=0;
   for(let j=i;j<Math.min(i+96000,wav.length);j+=2){
     const x=wav.readInt16LE(j)/32768;
     peak=Math.max(peak,Math.abs(x));power+=x*x;
   }
   if(i>44&&i+3*96000<wav.length)min=Math.min(min,Math.sqrt(power/48000));
 }
 assert.ok(min>0.00001&&peak<.99&&peak>.5,w.title+" level "+min);
 const lengths=lines.map(l=>l[1].length).sort((a,b)=>a-b);
 const first=choruses[0],lead=w.notes.filter(n=>n.beat>=first.start&&n.beat<first.end);
 const pitches=lead.map(n=>n.pitch),span=Math.max(...pitches)-Math.min(...pitches);
 const steps=pitches.slice(1).filter((v,i)=>Math.abs(v-pitches[i])<=2).length/(pitches.length-1);
 stats.push([id,w.title,theme,secs.toFixed(2),w.bpm,w.key,lines.length,w.words.length,lengths[Math.floor(lines.length/2)],span,steps.toFixed(2),w.notes.length,w.arrangement.events.length,p.events,(20*Math.log10(min)).toFixed(2)]);
 stats.at(-1).push(w.vocal.voiceName,direction.sid,...sounds,direction.groove,direction.form);
 tracks.push({id,title:w.title,theme,voice:w.vocal.voiceName,sounds,key:w.key,bpm:w.bpm,seconds:secs,clock:stamp(Math.round(secs)),lines,chorus:first.start*60/w.bpm});
}
for(const collection of [titles,hooks,voices,speakers,forms,bands,takes]) assert.equal(collection.size,tracks.length);
const duration=tracks.reduce((s,t)=>s+t.seconds,0);
console.log(tracks.length,"tracks",themes.size,"themes",hooks.size,"distinct opening contours",stamp(Math.round(duration)));
if(!process.argv.includes("--partial")){
 assert.equal(tracks.length,20);
 assert.ok(themes.size>=13);
}
fs.writeFileSync(path.join(root,"曲目核验.csv"),"\ufeff编号,曲名,主题,时长秒,速度,调性,行数,歌词字数,句长中位数,副歌音域半音,副歌连续音程不超过二度的比例,主旋律音符数,伴奏事件数,全曲播放事件数,主体最弱整秒电平dBFS,人声,音色编号,主奏,和弦,铺底,律动,曲式\n"+stats.map(s=>s.join(",")).join("\n"));
fs.writeFileSync(path.join(root,"潮汐以外.m3u8"),"#EXTM3U\n"+tracks.map(s=>"#EXTINF:"+Math.round(s.seconds)+","+s.title+"\n"+s.id+"/完整混音.wav").join("\n")+"\n");
const page=fs.readFileSync(new URL("./player.html",import.meta.url),"utf8").replace("/*SONGS*/",JSON.stringify(tracks).replaceAll("<","\\u003c")).replace("{{total}}",stamp(Math.round(duration)));
fs.writeFileSync(path.join(root,"潮汐以外.html"),page);
