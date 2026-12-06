import fs from "node:fs";
import path from "node:path";
import {newMoodWork} from "../../packages/music-core/mood.ts";
import {seconds} from "../../packages/music-core/index.ts";
import {moodInputSignature,moodTimeline} from "../../packages/music-core/mood-curve.ts";
import {profileFor,knownLyric} from "../../packages/music-core/pop.ts";
import {arrange} from "../../packages/music-core/arrangement.ts";
import {singingSegments} from "../../packages/music-core/singing.ts";
import {createHash} from "node:crypto";
import {lyricForm} from "../../packages/music-core/lyric-craft.ts";
import {recommendTitles, scoreLines} from "../../packages/music-core/song-title.ts";
import {workProsody} from "../../packages/music-core/lyric-prosody.ts";
const album="outputs/tide";
const hash=x=>createHash("sha256").update(x).digest("hex");
function score(id) {
 const source=fs.readFileSync(new URL(id+".txt",import.meta.url),"utf8").trim();
 const [header,order,...rows]=source.split(/\r?\n/).filter(Boolean);
 const [title,theme,voice,sid,key,base0,lead,comp,pad,groove,density,gender,speed,air,vib,hz]=header.split(" ");
 const style={sid:+sid,gender:+gender,speed:+speed,air:+air,vib:+vib,hz:+hz,voice,groove};
 const seed=+id,base=+base0,minor=key.endsWith("m");
 const scale=minor?[0,2,3,5,7,8,10]:[0,2,4,5,7,9,11];
 const pitch=d=>base+scale[(d+6)%7]+(d>7?12:d<1?-12:0);
 const dir=path.join(album,id);fs.mkdirSync(dir,{recursive:true});
 const file=name=>path.join(dir,name);
 const w=newMoodWork(lead);
 if(fs.existsSync(file("work.json")))w.id=JSON.parse(fs.readFileSync(file("work.json"))).id;
 Object.assign(w,{title,key:key.replace("m","")+(minor?" 小调":" 大调"),sections:[]});
 const m=w.mood;
 Object.assign(m,{scene:theme+" · "+title,style:+density<50?"ballad":+density>78?"dance":"pop",gridMode:"production",pop:{strength:87,seed}});
 Object.assign(m.band,{density:+density,seed,harmony:comp.includes("guitar")?"guitar":"piano",sounds:{chords:comp,strings:pad}});
 m.band.mix.chords.level=78;m.band.mix.bass.level=81;m.band.mix.strings.level=46;
 const lyric=[],parts={};
 for(const row of rows){
   const [letter,...lines]=row.split(/\s+/);
   parts[letter]=lines.map(token=>{
     const match=token.match(/^(\d+)(?:\/(\d))?(\p{Script=Han}+)$/u);
     if(!match||knownLyric(match[3]))throw Error(token);
     return {shape:[...match[1]].map(Number),beats:4*Number(match[2]||2),text:match[3]};
   });
 }
 let beat=0;
 function add(t,d,dur,vel) {
   const gate=dur>.66?.94:.97;
   const n={beat:t,length:+(dur*gate).toFixed(4),instrumentGate:gate,pitch:pitch(d),velocity:vel,track:w.tracks[0].id,id:"n"+w.notes.length};
   if(!(n.length>0&&n.pitch>0))throw Error("bad note "+t);
   w.notes.push(n);return n.id;
 }
 const figures=parts.H.map(l=>l.shape);
 let verse=0;
 for(const label of order.split(" ")){
   const start=beat, instr=/^[igo]/.test(label), hook=/^[HFKR]/.test(label);
   const role=instr?(label[0]==='i'?'intro':label[0]==='o'?'outro':'bridge'):hook?'chorus':/^[BPQ]/.test(label)?'bridge':'verse';
   if(instr){
     const bars=+label.slice(1);
     for(let bar=0;bar<bars;bar++){
       const final=role==="outro"&&bar===bars-1;
       let figure=figures[(Math.floor(bar/2)+(role==="intro"?0:2))%figures.length];
       const rhythm=final?[0]:[[0,.5,1,2,3],[.5,1.5,2,2.5,3],[0,1,1.5,2.5],[0,.75,1.5,2,2.75,3.5],[0,1.5,2.5],[0,.5,1.5,2,3.5]][(seed+bar%2+(role==='bridge'?1:0))%6];
       rhythm.forEach((at,k)=>{
         let d=figure[(k+(bar%2?Math.floor(figure.length/2):0))%figure.length];
         if(role==="bridge"&&bar%2===0)d=Math.min(9,d+1);
         add(beat+at,final?1:d,(rhythm[k+1]??3.85)-at,final?.6:role==='outro'?.7:.94);
       });
       beat+=4;
     }
   }else{
     const block=parts[label];if(!block)throw Error('missing '+label);
     lyric.push(block.map(s=>s.text).join("\n"));
     block.forEach(({shape,text,beats},j)=>{
       const n=Math.max(shape.length,text.length);
       const ticks=beats*2;
       if(n>ticks-1)throw Error('too dense '+text);
       const phase=(seed*7+j%3+(hook?0:verse*2))%9;
       // Each rhythm has its own attack pattern and accents. Keep space for the long vowel.
       const grids=[[0,1,2,4,5,6,8,10,11,12],[1,2,4,5,6,7,8,9,11,12],[0,2,3,4,6,7,8,10,12,13],[0,1,3,4,5,7,8,9,10,12],[0,3,4,5,6,8,9,10,11,12],[1,2,3,5,6,8,9,11,12,13],[0,1,2,3,4,6,7,8,10,11],[0,2,3,5,7,8,9,10,12,13],[0,1,2,3,5,6,9,10,11,13]];
       const grid=grids[phase];
       const hits=Array.from({length:n},(_,k)=>n<=10&&ticks>=16?Math.round(grid[Math.round(k*9/(n-1))]*ticks/16):Math.round(k*(ticks-2)/(n-1)));
       const onset=hits.map(t=>t/2+(t%2&&['swing','soul','shuffle'].includes(groove)?.125:0));
       const begin=w.words.length;
       for(let k=0;k<n;k++){
         const pos=Math.min(k,text.length-1);
         const d=shape[Math.round(k*(shape.length-1)/(n-1))];
         const at=onset[k],tail=j===block.length-1?.5:.65;
         const end=onset[k+1]??Math.max(at+.375,beats-tail);
         const note=add(beat+at,d,end-at,(hook?.75:.52)+(at%2===0?.115:0)+(label==="F"?.09:0));
         if(w.words.length===begin+pos)w.words.push({text:text[pos],notes:[]});
         w.words.at(-1).notes.push(note);
       }
       w.words.at(-1).text+="\n";beat+=beats;
     });
     if(role==='verse')verse++;
   }
   w.sections.push({role,start,end:beat});
 }
 w.bars=beat/4;w.bpm=Math.round(w.bars*240/210);
 if(w.bpm<62||w.bpm>152)throw Error("tempo "+w.bpm);
 w.words.at(-1).text=w.words.at(-1).text.trim();
 m.lyricDraft=lyric.join("\n\n");m.durationSeconds=Math.round(seconds(w));
 m.curve=Array.from({length:w.bars},(_,i)=>{
   const notes=w.notes.filter(n=>n.beat>=4*i&&n.beat<4*(i+1));
   const avg=notes.reduce((s,n)=>s+n.pitch,0)/notes.length;
   return {x:i/(w.bars-1),y:notes.length?Math.min(.99,Math.max(.04,(avg-base+2)/17)):.15};
 });
 m.snapshot={scene:m.scene,instrument:lead,interpretation:theme+" · "+groove+" · "+voice+" · "+w.bpm+" BPM",creativeIntent:m.scene+"，"+w.bpm+" BPM",pop:profileFor(m),timeline:moodTimeline(m),inputSignature:moodInputSignature(m)};
 w.arrangement=arrange(w);
 const events=w.arrangement.events;
 const first=w.sections.find(s=>s.role==="chorus").start;
 const last=w.sections.filter(s=>s.role==="chorus").at(-1).start;
 const grooveMap={rock:[0,1.5,2,2.5],rush:[0,.75,2,3.5],pulse:[0,1,2,3],swing:[0,1.625,2.625],soul:[0,1.5,2.625],shuffle:[0,1.625,2,3.625],folk:[0,2],waltz:[0,1.5,3],slow:[0,2.5],trap:[0,.75,2.25,3.5],march:[0,1.5,2,3],funk:[0,.75,1.5,2.5,3.5],hush:[0,3],latin:[0,1.5,2.5,3]};
 const fills=[];
 for(let i=0;i<w.bars-1;i++){
   const t=i*4,role=w.sections.find(s=>s.start<=t&&s.end>t).role;
   const group=events.filter(e=>e.beat>=t&&e.beat<t+4);
   const up=role==='chorus',lastLift=up&&t>=last;
   const drop=(t===last-4&&last>0)||role==='outro'||role==='intro'&&+density<72;
   const gain=drop?.18:up?lastLift?1.19:1.06:role==='bridge'?.72:t<first?.55:.87;
   for(const e of group){
     const g=e.part==='drums'||e.part==='bass'?gain:e.part==='strings'?(up?1:.48):up?1.03:.87;
     e.velocity=+Math.min(.98,e.velocity*g).toFixed(3);
   }
   if(drop)continue;
   const ch=Array.from(new Set(group.filter(e=>e.part==="chords").map(e=>e.pitch))).sort((a,b)=>a-b);
   const bass=group.find(e=>e.part==='bass');
   if(!bass||ch.length<3)continue;
   (grooveMap[groove]??[0,2]).forEach((a,k)=>{
     if(!k||!up&&+density<60||group.some(e=>e.part==='drums'&&e.pitch===36&&Math.abs(e.beat-t-a)<.36))return;
     fills.push({part:'drums',pitch:36,velocity:.38*gain,beat:t+a,length:.32});
   });
   if((i+seed)%2===0||up||+density<50){
     const pattern=[[.5,1,2.5,3],[.75,1.5,2.25,3.5],[1,1.5,3],[.5,1.5,2.5,3.5],[.75,2.5,3.25]][seed%5];
     pattern.forEach((a,k)=>fills.push({part:"chords",pitch:ch[(k+seed+i)%3]+12,length:Math.min(.46,4-a),velocity:up?.21:.16,beat:t+a}));
   }
 }
 w.arrangement.events=events.filter(e=>e.velocity>.025).concat(fills).sort((a,b)=>a.beat-b.beat);
 const seg=singingSegments(w);
 const data=JSON.stringify(seg);
 w.vocal={id:hash("envelope2"+data+JSON.stringify(style)).slice(0,16),voiceName:voice+" · 合成",durationMs:Math.round(seconds(w)*1000)};
 fs.writeFileSync(file("歌词.txt"),title+"\n\n"+m.lyricDraft+"\n");
 fs.writeFileSync(file("segments.json"),data);
 const {hook,candidates}=recommendTitles(scoreLines(w),[title]);
 fs.writeFileSync(file("direction.json"),JSON.stringify({...style,form:order,guide:lyricForm(theme,seed),
   hook,titleOptions:candidates.slice(0,3),prosody:workProsody(w)}));
 fs.writeFileSync(file("work.json"),JSON.stringify(w));
 console.log(id,title,w.bpm,seconds(w).toFixed(2),w.words.length,seg.length,Math.round(seg[0].time[0]/1000),Math.round(seg.at(-1).time[1]/1000));
}
process.argv.slice(2).forEach(score);
