import fs from "node:fs";
import {performanceCurve,moodTimeline,moodInputSignature} from "../../packages/music-core/mood-curve.ts";
for(let n=1;n<=20;n++){
 const file="outputs/tide-live/"+String(n).padStart(2,"0")+"/studio.json";
 const w=JSON.parse(fs.readFileSync(file));
 const m=w.mood;
 m.curve=performanceCurve(w);
 m.categories=["低回","舒展","推进","高涨"].map((name,i)=>({id:"stage"+i,name}));
 m.bands=m.categories.map(({id},i)=>({categoryId:id,low:i/4,high:(i+1)/4-.005}));
 m.snapshot.timeline=moodTimeline(m);
 m.snapshot.inputSignature=moodInputSignature(m);
 m.snapshot.interpretation=m.snapshot.interpretation.replace(" · 重制版","")+" · 重制版";
 fs.writeFileSync(file,JSON.stringify(w));
}
