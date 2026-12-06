// Run against the current studio profile and native Rust commands.
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { planLyricScore, composeLyricScore, polishLyricPrompt, parsePolishedLyrics, parseLyricScore, lyricScorePrompt } from "../../packages/music-core/lyric-score.ts";
import { singingSegments } from "../../packages/music-core/singing.ts";
import { workUnitCues } from "../../packages/music-core/lyric-timing.ts";
import { exportMidi } from "../../apps/desktop/src/score-files.ts";
import { vocalMusicXml } from "../../apps/desktop/src/vocal-xml.ts";

const root=fileURLToPath(new URL("../../",import.meta.url));
const album=path.join(root,"outputs/2026-12-12");
const scratch=path.join(root,".build","album-jobs");
const hostDir=path.join(root,"apps/desktop/src-tauri/target/release/examples");
const initialHost=path.join(hostDir,"album_job_initial.exe");
const exe=process.env.MOMO_ALBUM_HOST || (process.argv[2]==="sing" && existsSync(initialHost) ? initialHost : path.join(hostDir,"album_job.exe"));
await fs.mkdir(scratch,{recursive:true});
const release=path.dirname(path.dirname(exe));
async function stage(name) {
  const target=path.join(path.dirname(exe),name);
  try {await fs.access(target)} catch {await fs.copyFile(path.join(release,name),target)}
}
await stage("WebView2Loader.dll");
await fs.mkdir(path.join(path.dirname(exe),"runtime"),{recursive:true});
// Keep existing example binaries on the same momo-base runtime as the desktop.
await fs.copyFile(path.join(root,"apps/desktop/src-tauri/resources/harness.zip"),path.join(path.dirname(exe),"runtime/harness.zip"));
const read=async f=>JSON.parse(await fs.readFile(f,"utf8"));
const write=(f,v)=>fs.writeFile(f,JSON.stringify(v,null,2));
async function job(id, workId, action, args) {
  const prefix=path.join(scratch,id+"-"+action+(args.options?"-"+args.options.voice:""));
  await write(prefix+".json",{workId,action,...args});
  await fs.rm(prefix+".result.json",{force:true});
  await new Promise((ok,fail)=>{
    const process=spawn(exe,[prefix+".json",prefix+".result.json"],{windowsHide:true,stdio:["ignore","ignore","inherit"]});
    process.once("error",fail);process.once("exit",ok);
  });
  const result=await read(prefix+".result.json");
  if(result.error)throw Error(result.error);
  return result;
}
function validLines(text) {
  const rows=text.split(/\r?\n/u).map(l=>l.replace(/[\p{White_Space}\p{P}]/gu,"")).filter(Boolean);
  if(rows.length!==6 || rows.some(l=>!/^\p{Script=Han}{5,10}$/u.test(l)) || new Set(rows).size!==6)
    throw Error("模型没有生成六句各五至十字的可唱歌词");
  return rows;
}
function scoreQuality(score) {
  const idToNote = new Map(score.notes.map(n=>[n.id,n]));
  const durations=new Set(), pitches=new Set();
  const contours=score.sections.map(s=>{
    const notes=score.words.map(w=>idToNote.get(w.notes[0])).filter(n=>n.beat>=s.start && n.beat<s.end);
    notes.forEach(n=>{durations.add(n.length);pitches.add(n.pitch)});
    return {pattern:notes.map(n=>[n.beat-s.start,n.pitch,n.length]),mean:notes.reduce((sum,n)=>sum+n.pitch,0)/notes.length};
  });
  return contours.length===4 && durations.size>=3 && pitches.size>=5 &&
    JSON.stringify(contours[1].pattern)===JSON.stringify(contours[3].pattern) &&
    contours[1].mean>=Math.min(contours[0].mean,contours[2].mean)+1;
}
async function prepare(id) {
  const dir=path.join(album,id),work=await read(path.join(dir,"work.json"));
  const file=path.join(dir,"generation.json");
  try{if((await read(file)).lyrics==="studio-model")return}catch{}
  const original=work.mood.lyricDraft;
  const stanzas=original.split(/\n\n/u);
  const sketch=[stanzas[0],stanzas[1].split("\n").slice(0,2).join("\n"),stanzas[2]].join("\n\n");
  let rows, issue="";
  for(let attempt=0;attempt<3&&!rows;attempt++){
    const intent="围绕题名「"+work.title+"」写六句有新细节的普通话原创歌词，三段各两行，依次写第一主歌、副歌、第二主歌；后期会重唱副歌。每行5至10个汉字，保留同一视角，副歌一句能单独唱，避免生硬倒装。只返回六句，可插入空行，不加段名和标点。"+issue;
    try {
      const scope=(process.env.MOMO_NEW_LYRIC_SESSION || attempt) ? crypto.randomUUID() : work.id;
      const r=await job(id,scope,"lyrics",{prompt:polishLyricPrompt(sketch,intent,work.title)});
      rows=validLines(parsePolishedLyrics(r.reply));
    } catch(e) {issue=e.message; console.error(id,"歌词生成重试",issue);}
  }
  if(!rows)throw Error(id+" "+issue);
  const [a,b,c,d,e,f]=rows;
  const lyric=[a+"\n"+b,c+"\n"+d,e+"\n"+f,c+"\n"+d].join("\n\n");
  // Two bars per line at a fixed tempo derived from the original duration.
  const bpm=4800/work.mood.durationSeconds;
  work.mood.durationSeconds=Math.round(3840/bpm);
  const intent=(3840/work.mood.durationSeconds)+" BPM";
  const plan=planLyricScore(work.mood,lyric,intent);
  let score,source,reason;
  try{
    const raw=await job(id,work.id,"score",{prompt:lyricScorePrompt(plan,work.title,intent+"；重复副歌保持完全相同的音高和节奏。每句尾至少留半拍换气。")});
    score=parseLyricScore(raw.reply,plan,work.tracks[0].id);
    if(!scoreQuality(score))throw Error("副歌复现、音域或时值变化需要修正");
    source="studio-model";
  }catch(error){
    reason=String(error.message).slice(0,220);
    score=composeLyricScore(plan,work.tracks[0].id);
    source="studio-local-composer";
  }
  Object.assign(work,score);
  work.mood.lyricDraft=lyric;
  Object.assign(work.mood.snapshot,{interpretation:score.interpretation,creativeIntent:intent,lyricSource:"工作室模型生成",timeline:plan.timeline});
  work.lyricPrompt=work.title;
  const voice=(await read(path.join(dir,"singer.json"))).voice;
  await write(path.join(dir,"singer.json"),{voice,segments:singingSegments(work)});
  await write(path.join(dir,"work.json"),work);
  await fs.writeFile(path.join(dir,"歌词.txt"),work.title+"\n\n"+lyric+"\n");
  await fs.writeFile(path.join(dir,"vocal.musicxml"),vocalMusicXml(work));
  await fs.writeFile(path.join(dir,"vocal.mid"),exportMidi(work,workUnitCues(work)));
  await write(file,{lyrics:"studio-model",score:source,issue:reason,structure:"主歌 / 副歌 / 主歌 / 副歌"});
  console.log(id,work.title,source,"lyrics and score ready");
}
async function sing(id){
  const dir=path.join(album,id);
  const work=await read(path.join(dir,"work.json"));
  const generation=await read(path.join(dir,"generation.json"));
  const {voice,segments}=await read(path.join(dir,"singer.json"));
  const options={voice,precision:"q8",steps:Number(process.env.MOMO_ALBUM_STEPS??4),guidance:Number(process.env.MOMO_ALBUM_GUIDANCE??0),pitchShift:0,seed:Number(process.env.MOMO_ALBUM_SEED??20261212)+Number(id),threads:6};
  console.log(id,work.title,"render_singing",segments.length);
  const track=await job(id,work.id,"sing",{durationMs:work.mood.durationSeconds*1000,segments,options});
  await fs.copyFile(path.join(process.env.LOCALAPPDATA,"studio.momo.music/singing/takes",work.id,track.id+".wav"),path.join(dir,"vocal.wav"));
  work.vocal=track;
  await write(path.join(dir,"work.json"),work);
  await write(path.join(dir,"generation.json"),{...generation,singer:"内置 SoulX-Singer Q8",options,track});
  await job(id,work.id,"save",{work});
  console.log(id,work.title,"saved",track.id);
}
// Review a second take on the same score and retain the initial render for A/B.
const lyricEdits = {
  "02": ["剩下的我来还你一遍","剩下的路我陪你走完"],
  "04": ["膝盖贴上小猫的呼噜","膝盖贴着花猫的胶布"],
  "07": ["长凳太窄挨着球场","球场边的长凳太窄"],
};
async function candidate(id) {
  const dir=path.join(album,id);
  const original=existsSync(path.join(dir,"initial","work.json")) ? path.join(dir,"initial") : dir;
  const work=await read(path.join(original,"work.json"));
  const metadata=await read(path.join(original,"generation.json"));
  if (!metadata.lyrics) throw Error("缺少工作室生成记录");
  let lyrics=work.mood.lyricDraft;
  const edit=lyricEdits[id];
  if(edit)lyrics=lyrics.replaceAll(...edit);
  const intent=work.bpm+" BPM";
  const plan=planLyricScore(work.mood,work.mood.lyricDraft,intent);
  // Reuse the original model's phrase-level notes; the same lyric unit count
  // preserves its anchors. The ordinary composer applies the cadence repair.
  let score;
  if(metadata.score==="studio-model"){
    const result=await read(path.join(scratch,id+"-score.result.json"));
    score=parseLyricScore(result.reply,plan,work.tracks[0].id);
  }else{
    score=composeLyricScore(plan,work.tracks[0].id);
  }
  Object.assign(work,score);
  if(edit){
    const characters=[...lyrics.replace(/\s/gu,"")];
    if(characters.length!==work.words.length)throw Error("改词需要重新对齐音符");
    work.words=work.words.map((word,i)=>({...word,text:characters[i]+(word.text.endsWith("\n")?"\n":"")}));
  }
  work.mood.lyricDraft=lyrics;
  const segments=singingSegments(work);
  const options={voice:"qixuan",steps:Number(process.env.MOMO_ALBUM_REVIEW_STEPS ?? 8),guidance:0,pitchShift:0,seed:Number(process.env.MOMO_ALBUM_REVIEW_SEED ?? 20261212)+Number(id),threads:2};
  const track=await job(id,work.id,"sing",{durationMs:work.mood.durationSeconds*1000,segments,options});
  work.vocal=track;
  const dest=path.join(dir,"review");
  await fs.mkdir(dest,{recursive:true});
  await fs.copyFile(path.join(process.env.LOCALAPPDATA,"studio.momo.music/singing/takes",work.id,track.id+".wav"),path.join(dest,"vocal.wav"));
  await write(path.join(dest,"work.json"),work);
  await write(path.join(dest,"generation.json"),{...metadata,singer:"绮萱 v2.7 · DiffSinger",options,track,lyricEdit:edit});
  await write(path.join(dest,"singer.json"),{voice:"qixuan",segments});
  await fs.writeFile(path.join(dest,"歌词.txt"),work.title+"\n\n"+lyrics+"\n");
  await fs.writeFile(path.join(dest,"vocal.musicxml"),vocalMusicXml(work));
  await fs.writeFile(path.join(dest,"vocal.mid"),exportMidi(work,workUnitCues(work)));
  console.log(id,"review take ready",track.id);
}
const [action,...ids]=process.argv.slice(2);
for(const id of (ids.length?ids:Array.from({length:10},(_,i)=>String(i+1).padStart(2,"0")))){
  if(action==="prepare")await prepare(id);
  else if(action==="sing")await sing(id);
  else if(action==="review")await candidate(id);
  else if(action==="notation"){
    const dir=path.join(album,id);
    for(const version of [dir,path.join(dir,"initial"),path.join(dir,"review")]){
      if(!existsSync(path.join(version,"work.json")))continue;
      const work=await read(path.join(version,"work.json"));
      await fs.writeFile(path.join(version,"vocal.musicxml"),vocalMusicXml(work));
    }
  }
  else if(action==="save"){
    const work=await read(path.join(album,id,"work.json"));
    await job(id,work.id,"save",{work});
  }else throw Error("Use prepare, sing, review, notation or save");
}
