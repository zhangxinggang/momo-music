const out=process.argv[2]+'/';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {workUnitCues} from '../../packages/music-core/lyric-timing.ts';
import {exportMidi,formatLrc} from '../../apps/desktop/src/score-files.ts';
import {vocalMusicXml} from '../../apps/desktop/src/vocal-xml.ts';
import {knownLyric} from '../../packages/music-core/pop.ts';
import {workProsody} from '../../packages/music-core/lyric-prosody.ts';
const w=JSON.parse(fs.readFileSync(out+'studio.json','utf8'));
const base=path.join(process.argv[3],w.title), lyric=w.mood.lyricDraft;
const notes=new Map(w.notes.map(n=>[n.id,n]));
const cues=[];
let line='',at=0;
for(const word of w.words){
 if(!line)at=notes.get(word.notes[0]).beat*60/w.bpm;
 line+=word.text.trim();
 if(word.text.includes('\n')||word===w.words.at(-1)){
  cues.push({text:line,at});
  line='';
 }
}
assert.equal(cues.map(c=>c.text).join('\n'),lyric.replaceAll('\n\n','\n'));
assert.equal(cues.length,37);
assert(cues.every((c,i)=>!i||c.at>cues[i-1].at));
assert(!cues.some(c=>knownLyric(c.text)));
console.log('Prosody review',workProsody(w));
fs.writeFileSync(base+'.lrc','[ti:'+w.title+']\n'+formatLrc(cues)+'\n');
fs.writeFileSync(base+'.txt','《'+w.title+'》\n\n'+lyric+'\n');
fs.writeFileSync(base+'.mid',exportMidi(w,workUnitCues(w)));
fs.writeFileSync(base+'.musicxml',vocalMusicXml(w));
console.log(w.title,w.id,cues.length,cues[0],cues.at(-1),w.vocal);
if(process.argv.includes('--stage')){
 const digest=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
 assert.equal(digest(base+'.wav').slice(0,16),w.vocal.masterId);
 for(const [id,file] of [[w.vocal.id,out+w.vocal.id+'.wav'],[w.vocal.masterId,base+'.wav']]){
   assert.match(id,/^[a-f0-9]{16}$/);
   const dest=path.join(process.env.LOCALAPPDATA,'studio.momo.music','singing','takes',w.id,id+'.wav');
   fs.mkdirSync(path.dirname(dest),{recursive:true});
   if(!fs.existsSync(dest))fs.copyFileSync(file,dest,fs.constants.COPYFILE_EXCL);
   assert.equal(digest(dest),digest(file));
 }
 fs.writeFileSync(out+'save-input.json',JSON.stringify({action:'save',workId:w.id,work:w}));
}
