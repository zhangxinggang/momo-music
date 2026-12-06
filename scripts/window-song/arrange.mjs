import fs from 'node:fs';
import {arrange} from '../../packages/music-core/arrangement.ts';
const dir=process.argv[2],w=JSON.parse(fs.readFileSync(dir+'/score.json','utf8'));
const a=arrange(w);
const starts=[0,64,96,176,208,256,288];
// The second verse and coda sustain their final word almost to beat four.
// Use eighth-note replies there so neither clap is under the sung vowel.
const hits=starts.flatMap(b=>[b+6,b+7]).concat([159,159.5,319,319.5]).sort((a,b)=>a-b);
const nearClap=t=>hits.some(v=>t>=v-.55&&t<v+.65);
// Thin the verse and stop the rhythm section for the two-beat replies.
a.events=a.events.filter(e=>{
  const t=e.beat, bar=Math.floor(t/4);
  if(t>=317.5 || nearClap(t))return false;
  if(t<8 && e.part!=='strings')return false;
  if(bar>=56&&bar<60&&['drums','bass','chords'].includes(e.part))return false;
  if(bar>=60&&bar<64&&e.part==='drums'&&t<248)return false;
  if(bar>=76&&e.part==='drums')return false;
  if((bar<6 || (bar>=8&&bar<12)) && e.part==='drums' && e.pitch!==36)return false;
  return true;
});
for(const e of a.events){
 const bar=Math.floor(e.beat/4), off=e.beat%4;
 if(e.part==='chords'){
   // Open up the verses. Spread downstrokes, put alternate replies on
   // the upbeat and leave space for the two claps.
   const chorus=(bar>=16&&bar<28)||(bar>=44&&bar<56)||(bar>=64&&bar<76);
   const reply=off>=2&&off<2.12;
   const spread=(off%1)*(!chorus&&bar%2===0?2:.33);
   e.beat+=spread+(reply&&bar%2 ? -.5 : 0);
   e.length=Math.min(4*bar+3.94-e.beat, (reply?.91:1.36)*e.length);
   e.velocity*=chorus?(reply?.68:.89):(reply?.48:.73);
 }
 const cut=hits.find(t=>t>e.beat&&t<e.beat+e.length+.05);
 if(cut)e.length=Math.max(.04,cut-e.beat-.05);
 if(e.part==='drums' && e.pitch===49)e.velocity*=.56;
 if(e.part==='strings')e.velocity*=.88;
 if(e.part==='chords'&&e.pitch<49)e.pitch+=12;
}
const add=(part,beat,pitch,length,velocity)=>a.events.push({part,beat,pitch,length,velocity});
for(const [i,t] of hits.entries())add('drums',t,39,.29,i%2===0?.7:.84);
for(const b of [0,224,232,240,248,304,312]){
 const tones=b===224?[59,62,66,69]:b===232?[55,59,62,69]:b===240?[64,67,71,74]:b===248?[57,61,64,71]:[62,66,69,76];
 for(const [j,p] of tones.entries())add('strings',b+j*.5,p,Math.min(3.75-j*.5,1.9),.32);
}
for(const b of [64,176,256]){
 for(const k of [0,8,16,24,32,40]){
   const at=b+k;
   for(const t of [1,3,5,7]){
     if(!nearClap(at+t))add('drums',at+t+.025,39,.26,b===256?.34:.21);
   }
 }
 for(const [k,p] of [[14,78],[14.5,76],[15,74],[29.5,71],[30,74],[31,76],[31.5,73]]){
   add('strings',b+k,p,.42,.32);
 }
}
// Answer the voice in the instrumental break with a short upper piano line.
for(const [at,p,d] of [[113.5,78,.5],[114,76,.5],[114.5,74,1.1],
  [116.75,69,.6],[117.5,71,1.4],[119,74,.75],[120,79,1.6],
  [122,78,.5],[122.5,76,.68],[123.5,74,1.28],[125,73,.5],[125.5,69,1.8]]){
  add('strings',at,p,d,.46);
}
for(const bar of [15,43,63]){
 for(const [at,p] of [[2,45],[2.5,45],[3,43],[3.25,43],[3.5,38]])add('drums',bar*4+at,p,.21,.29+.046*(at-2));
}
a.events.sort((x,y)=>x.beat-y.beat);
w.arrangement=a;
fs.writeFileSync(dir+'/arranged.json',JSON.stringify(w));
console.log(a.events.length,'band notes,',hits.length,'response claps');
