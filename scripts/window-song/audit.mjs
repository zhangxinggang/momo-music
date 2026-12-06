// Validate the 24-bit prints, aligned vocal lines and instrumental responses.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
const [dir,out]=process.argv.slice(2);
const w=JSON.parse(fs.readFileSync(path.join(dir,"studio.json")));
const rate=48000, samples=Math.round(rate*w.bars*240/w.bpm);
function read(name) {
  const buf=fs.readFileSync(path.join(out,name+".wav"));
  assert.equal(buf.toString("ascii",8,12),"WAVE");
  assert.equal(buf.readUInt32LE(24),rate);
  assert.equal(buf.readUInt16LE(22),2);
  assert.equal(buf.readUInt16LE(34),24);
  const start=buf.indexOf("data")+8;
  assert.equal(buf.length-start,samples*6);
  return buf.subarray(start);
}
const mix=read(w.title), a=read("人声"), b=read("伴奏");
let delta=0;
for(let i=0;i<mix.length;i+=3)
  delta=Math.max(delta,Math.abs(mix.readIntLE(i,3)-a.readIntLE(i,3)-b.readIntLE(i,3)));
assert.ok(delta<=2,"Stems do not sum to master");
const at=t=>Math.round(t*rate*60/w.bpm)*6;
function rms(x,start,end) {
  let energy=0, n=0;
  for(let i=at(start);i<at(end);i+=3) {
    energy+=(x.readIntLE(i,3)/8388608)**2;
    n++;
  }
  return 10*Math.log10(Math.max(1e-12,energy/n));
}
const byId=new Map(w.notes.map(n=>[n.id,n]));
let lines=[],line="",start=0;
for(const word of w.words){
  const head=byId.get(word.notes[0]),tail=byId.get(word.notes.at(-1));
  if (!line) start=head.beat;
  line+=word.text.trim();
  if(word.text.endsWith("\n")||word===w.words.at(-1)){
    const end=tail.beat+tail.length;
    const voice=rms(a,start,end),band=rms(b,start,end);
    assert.ok(voice>-38,"Low vocal signal in "+line);
    lines.push({line,start,voice,band,margin:voice-band});
    line="";
  }
}
assert.equal(lines.length,37);
const claps=w.arrangement.events.filter(e=>e.pitch===39&&e.part==="drums"&&e.velocity>=.7);
assert.equal(claps.length,18);
for(const e of claps)assert.ok(rms(b,e.beat,e.beat+.25)>-40);
const result={delta,claps:claps.length,lines};
fs.writeFileSync(path.join(dir,"audit.json"),JSON.stringify(result,null,2));
console.log("PCM error",delta,"LSB. Audible claps",claps.length,"Vocal lines",lines.length);
console.log("Lowest vocal RMS",Math.min(...lines.map(l=>l.voice)),"Min/median vocal to band dB",
  ...[0,18].map(i=>lines.map(l=>l.margin).sort((a,b)=>a-b)[i]));
