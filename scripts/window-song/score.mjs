// Run from the repository root with Node 22 --experimental-strip-types.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { newMoodWork } from '../../packages/music-core/mood.ts';
import { seconds, uid } from '../../packages/music-core/index.ts';
import { arrange } from '../../packages/music-core/arrangement.ts';
import { moodInputSignature, moodTimeline } from '../../packages/music-core/mood-curve.ts';
import { workProsody } from '../../packages/music-core/lyric-prosody.ts';
import { singingForVoice } from '../../packages/music-core/singing.ts';
import { singerDefaults, singerOptions } from '../../apps/desktop/src/singer-preferences.ts';

const dir = process.argv[2];
const theatre = process.argv.includes('--theatre');
if (!dir) throw Error("Supply an empty output directory");
fs.mkdirSync(dir,{recursive:true});
const write = (file,data) => fs.writeFileSync(dir+'/'+file+'.json',JSON.stringify(data),{flag:'wx'});
const w = newMoodWork('bright_acoustic_piano');
Object.assign(w,{title:theatre?'听见就拍两下（剧场版）':'听见就拍两下（舞台版）',key:'D 大调',bpm:106,bars:80,sections:[]});
const m=w.mood;
Object.assign(m,{durationSeconds:Math.round(seconds(w)),gridMode:'production',style:'pop',
  scene:'女孩在阳台练歌，隔街一扇亮着的窗成了她最初的观众。',
  curve:[.5,.28,.35,.52,.77,.68,.42,.51,.63,.79,.32,.58,.97,.84,.48].map((y,i)=>({x:i/14,y}))});
Object.assign(m.band,{density:70,seed:7,harmony:'guitar',sounds:{chords:'electric_guitar_clean',strings:'electric_piano_1'}});
for(const [part,level,pan] of [['bass',69,0],['drums',57,0],['chords',76,-34],['strings',67,34]])
  Object.assign(m.band.mix[part],{level,pan});
const hook='听见就拍两下';
const chorus=(last=false)=>[
 [hook,'558659',[0,.5,1.5,2.5,3,3.5,5.35]],
 [last?'整条街都涌起了海浪':'让这条街也起点海浪','568656328',[0,.5,1,1.5,2.5,3,3.5,4.5,5,7.5]],
 ['你藏了多久没说的话',last?'366585432':'366534352',[.5,1,1.5,2,2.5,3.5,4,4.5,5.5,7]],
 ['借我的声音唱',last?'235658':'235653',last?[0,.5,1,1.75,2.5,3.5,7.25]:[0,.5,1,2,3,4,7.25]],
 [hook,last?'558689':'558658',[0,.5,1.5,2.5,3,3.5,5.25]],
 last ? ['这一回换我为你鼓掌','668965328',[0,.5,1,1.5,2.5,3,3.5,4.5,5,7.5]]
   : theatre ? ['一扇窗，整座剧场','6896568',[0,.75,1.5,3,3.75,4.5,5.25,7.5]]
   : ['一扇窗也算满场','6896538',[0,.5,1.5,2.5,3.5,4,5,7.5]]
];
const parts=[
 ['intro','1455',[[hook,'335623',[0,1,1.5,2.5,3,3.5,5.25]],null]],
 ['verse','16344511',[
 ['九点半，收起围裙','3132353',[.5,1,1.5,3,3.5,4.5,5,6.25]],
 ['把一身油烟晾在阳台','233512321',[0,.5,1.5,2.5,3,4,4.5,5,6,7.25]],
 [theatre?'白衬衫，牛仔裤':'衣架挤着衣架','136532',[.75,1.25,2,3,3.5,4.5,6]],
 ['替我坐满第一排','2123565',[0,.5,1.5,2,3,3.5,4.5,7]]]],
 ['bridge','4255',[
 ['练了三百遍的开场白','456443231',[0,.5,1,2,2.5,3,3.5,4.5,5.5,7]],
 ['一看见人就忘','235567',[.5,1,1.5,2.5,3,4,6.5]]]],
 ['chorus','155643254511',chorus()],
 ['bridge','1645',[null,null]],
 ['verse','16344511',[
 ['对面楼，第七层','313235',[.5,1,1.5,3.25,4,4.5,6.25]],
 ['有人推开了半扇纱窗','233512321',[0,.5,1.5,2.5,3,4,4.5,5,6,7.25]],
 [theatre?'我慌忙低下头':'我正想躲回去','136532',[.75,1.25,2,3,3.5,4.5,6]],
 ['那双手拍了两下','2123565',[0,.5,1.5,2,3,3.5,4.5,7]]]],
 ['bridge','4255',[
 ['那晚我第一次没关窗','456443231',[0,.5,1,2,2.5,3,3.5,4.5,5.5,7]],
 ['把整首歌唱完','235567',[.5,1,1.5,2.5,3,4,6.5]]]],
 ['chorus','155643254511',chorus()],
 ['bridge','64412355',[
 ['后来有天我加班','6553231',[.5,1,1.5,2.75,3.25,4.25,5,7]],
 ['回来听见有人在唱','45653121',[0,.5,1.5,2,2.5,3.5,4,5,7]],
 ['唱到高音停了一下','23356532',[.5,1,1.5,2.5,3,3.5,4.5,5,6.75]],
 ['我放下包，跑向阳台','22345678',[0,.5,1,1.5,3,3.5,4,4.5,6]]]],
 ['chorus','155643254511',chorus(true)],
 ['outro','4511',[
 ['隔着一条街的两双手','456531321',[0,.5,1,1.5,2.5,3,3.5,4.5,5.5,7]],
 ['拍在了同一拍上','3565321',[0,.5,1,2,2.5,3,4,6.75]]]]
];
const pitches=[61,62,64,66,67,69,71,73,74,76];
const lines=[];
let beat=0;
function note(t,p,length,v){
 const n={track:w.tracks[0].id,id:uid(),pitch:pitches[p],beat:t,length,velocity:v};
 w.notes.push(n);return n.id;
}
for(const [role,chords,phrases] of parts){
 assert.equal(chords.length,2*phrases.length);
 const start=beat, stanza=[];
 [...chords].forEach((degree,i)=>m.band.locks[start/4+i]=Number(degree)-1);
 for(const phrase of phrases){
   if(!phrase){
     const figure=beat===8?'8532356':beat===112?'98653568':'6532325';
     const t=[0,.75,1.5,2.5,3,4.5,5.5,6.5,7.75];
     [...figure].forEach((p,j)=>note(beat+t[j],p,t[j+1]-t[j]-.08,.87-j%3*.09));
   }else{
     const [text,shape,t]=phrase,chars=text.match(/[^，]，?/gu);
     assert.equal(chars.length,shape.length,text);
     assert.equal(chars.length+1,t.length,text);
     chars.forEach((char,i)=>{
       const pitch=Number(shape[i]),len=t[i+1]-t[i],vel=.55+pitch*.033;
       const turn=i===chars.length-1 && len>1.75 && (pitch===9||pitch===3||pitch===8);
       const notes=turn?[note(beat+t[i],pitch,len-.5,vel),note(beat+t[i+1]-.5,pitch===9?8:pitch===3?2:6,.65*.75,vel-.1)]
         :[note(beat+t[i],pitch,len,vel)];
       w.words.push({text:char+(i===chars.length-1?'\n':''),notes});
     });
     stanza.push(text);
   }
   beat+=8;
 }
 if(stanza.length)lines.push(stanza.join('\n'));
 w.sections.push({role,start,end:beat});
}
assert.equal(beat,w.bars*4);
w.words.at(-1).text=w.words.at(-1).text.trim();
m.lyricDraft=lines.join('\n\n');
assert.equal(w.words.map(r=>r.text).join(''),m.lyricDraft.replaceAll('\n\n','\n'));
m.snapshot={instrument:m.instrument,scene:m.scene,creativeIntent:'明亮轻快的都市流行，半拍切分，副歌留出两记拍掌的空隙。',
  interpretation:theatre?'白衬衫和牛仔裤坐在第一排，隔街一扇窗成了整座剧场。':'从晾衣架前的独唱，到两扇窗之间的合唱。',lyricSource:m.lyricDraft,inputSignature:moodInputSignature(m),timeline:moodTimeline(m)};
w.arrangement=arrange(w);
const options={...singerDefaults,voice:'qixuan',threads:4,steps:14,seed:1229};
const segments=singingForVoice(w,options);
console.log(w.id,seconds(w),segments.length,workProsody(w));
write('score',w);
const job={action:'sing',workId:w.id,durationMs:Math.round(seconds(w)*1000),segments,options:singerOptions(options)};
write('qixuan',job);
const lead={...options,voice:'female',steps:10};
write('sing',{...job,segments:singingForVoice(w,lead),options:singerOptions(lead)});
