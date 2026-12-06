import fs from 'node:fs'
import assert from 'node:assert/strict'
import {newMoodWork} from '../../packages/music-core/mood.ts'
import {curveHeight,moodCubics,moodTimeline,moodInputSignature} from '../../packages/music-core/mood-curve.ts'
import {knownLyric, profileFor} from '../../packages/music-core/pop.ts'
import {arrange} from '../../packages/music-core/arrangement.ts'
import {singingSegments} from '../../packages/music-core/singing.ts'
import {workUnitCues} from '../../packages/music-core/lyric-timing.ts'
import {workProsody} from '../../packages/music-core/lyric-prosody.ts'
import {vocalMusicXml} from '../../apps/desktop/src/vocal-xml.ts'
import {exportMidi,formatLrc} from '../../apps/desktop/src/score-files.ts'
import {createHash} from 'node:crypto'
const root='outputs/afterhours'
const chart=JSON.parse(fs.readFileSync(new URL('../../docs/architecture/douyin-hot50-20270101.profile.json',import.meta.url)))
const palette={
 keys:['electric_piano_1','acoustic_grand_piano','violin'],
 guitar:['electric_guitar_clean','acoustic_guitar_steel','electric_piano_2'],
 felt:['music_box','acoustic_grand_piano','violin'],
 coast:['vibraphone','electric_piano_1','electric_guitar_jazz'],
 folk:['harmonica','acoustic_guitar_nylon','violin'],
 club:['electric_grand_piano','electric_piano_2','electric_guitar_clean'],
 soul:['electric_guitar_jazz','electric_piano_1','violin'],
 street:['bright_acoustic_piano','electric_guitar_clean','electric_piano_2'],
 harp:['orchestral_harp','acoustic_guitar_nylon','violin'],
 air:['celesta','electric_piano_2','violin']
}
const forms=['i2 A P H g2 D H B F o2','i2 A P H g4 D P H B F o2','i4 A P H g2 D B H F o2','i2 C A P H g2 D B H F o4','i4 A H g2 D P H B F o2']
const grids=[
 [0,1,2,4,5,6,8,9,10,12,13],[1,2,3,4,5,7,8,9,10,11,12],
 [0,2,3,4,6,7,8,9,10,11,13],[0,1,2,3,4,6,7,8,10,11,12],
 [0,1,3,4,5,6,8,10,11,12,13],[1,2,4,5,6,7,8,9,10,12,13],
 [0,1,2,3,5,6,7,8,9,10,12],[0,2,3,4,5,6,7,9,10,11,12]
]
const degreeLines=['12323532','35321231','32135653','23543532','53234532','31235321','32356532','55325231','12132353','33565321','23234565','53653232']
// Hand-drawn amplitudes at equally spaced times, independent of the note data.
const envelopes=[
 '374525798326637614398652','122345586433214658629753','153632787652537624458921',
 '123232578874212536773942','463576845673568823678951','221435577532623667725841',
 '112346568835543796569865','344323676315226513498652','222354754113325686147931',
 '243153686634531568446752','466454897336674583458974','124552683213463771234972',
 '345415675724512435908932','543585874354626864397852','113432586755342578347942'
]
const ids=process.argv.slice(2)
for (const song of fs.readFileSync(new URL('./songs.txt',import.meta.url),'utf8').trim().split(/\r?\n\s*\r?\n/)){
 const [header,...lines]=song.split(/\r?\n/)
 const [id,title,scene,tempo,key,style,shape,...motifs]=header.split(' ')
 if(ids.length&&!ids.includes(id))continue
 const seed=Number(id), wave=seed>15, bpm=Number(tempo)
 const dir=root+'/'+id+'/'
 fs.mkdirSync(dir,{recursive:true})
 const [lead,comp,pad]=palette[style]
 const minor=key.endsWith('m'),tonic=key.replace('m','')
 const base={A:57,Bb:58,B:59,C:60,D:62,Db:61,Eb:63,E:52,F:53,G:55,Ab:56,Gb:54}[tonic]
 assert(base&&motifs.length===4&&shape.length===7&&lines.length===6,header)
 const w=newMoodWork(lead),m=w.mood
 if(fs.existsSync(dir+'work.json')){
   const saved=JSON.parse(fs.readFileSync(dir+'work.json'))
   w.id=saved.id
   w.tracks[0].id=saved.tracks[0].id
 }
 Object.assign(w,{title,key:tonic+(minor?' 小调':' 大调'),bpm,sections:[],prompt:scene,lyricPrompt:title})
 const [A,P,H,D,B,end]=lines.map(l=>l.trim().split('|'))
 assert.deepEqual([A,P,H,D,B,end].map(x=>x.length),[4,2,4,4,2,2])
 const parts={A,P,H,D,B,C:H.slice(0,2),F:H.slice(0,2).concat(end)}
 const order=forms[(seed-1)%forms.length].split(' ')
 const phrase=chart.marker_beats.quartiles[1]
 let b=0
 const energy=[],lyrics=[],cues=[]
 const [a,p,h,d,r,f,z]=[...shape].map(Number)
 const levels={i:.16,A:.14+a*.048,P:.32+p*.045,H:.56+h*.04,C:.48+h*.035,g:.32+d*.042,D:.2+d*.048,B:.16+r*.054,F:.58+f*.04,o:.25}
 for(const label of order){
   const k=label[0],start=b,ls=parts[k]
   const role=({i:'intro',g:'bridge',o:'outro',P:'bridge',B:'bridge',H:'chorus',F:'chorus',C:'chorus'})[k]||'verse'
   b+=ls?ls.length*phrase:Number(label[1])*4
   w.sections.push({role,start,end:b})
   const e=levels[k],peak=(wave?.22+.055*z:.59)
   energy.push({x:start,y:e*(k==='B'?.63:.88)},{x:start+(b-start)*peak,y:Math.min(.99,e+.045)},{x:b-1,y:Math.max(.08,e-(k==='o'?.17:.035))})
 }
 w.bars=b/4
 energy.push({x:b,y:.04})
 const stroke=wave?[...envelopes[seed-16]].map((v,i,all)=>({x:i/(all.length-1),y:Number(v)/9})):[]
 const strokePath=moodCubics(stroke)
 const formPath=moodCubics(energy)
 const points=wave?Array.from({length:97},(_,i)=>{
   const x=i/96
   return {x,y:+(.58*curveHeight(formPath,x*b)+.42*curveHeight(strokePath,x)).toFixed(3)}
 }):energy.map(({x,y})=>({x:x/b,y:+y.toFixed(3)}))
 const cubics=moodCubics(points)
 const value=t=>curveHeight(cubics,t/b)
 const moodNames=bpm>109?['平静','好奇','期待','开心','兴奋']:minor?['失落','思念','犹豫','不舍','释然']:['平静','惦念','期待','心动','温暖']
 Object.assign(m,{durationSeconds:Math.round(60*b/bpm),style:bpm<92?'ballad':bpm>=120?'dance':'pop',scene,gridMode:'production',pop:{seed,strength:86}})
 if(wave)Object.assign(m,{drawMode:'waveform',waveform:points})
 else {
   // State signatures must also survive JSON decoding in older desktop releases.
   m.drawMode='state';m.curve=points.map(p=>({...p,x:+p.x.toFixed(12)}))
   m.categories=moodNames.map((name,i)=>({id:'feeling'+i,name}))
   m.bands=m.categories.map(({id},i)=>({categoryId:id,low:i/5,high:(i+1)/5}))
 }
 Object.assign(m.band,{density:Math.round(bpm*.6),seed:seed+47,harmony:comp.includes('guitar')?'guitar':'piano',sounds:{chords:comp,strings:pad}})
 const scale=minor?[0,2,3,5,7,8,10]:[0,2,4,5,7,9,11]
 function add(t,degree,len,velocity){
    const pitch=base+scale[(degree+6)%7]+(degree>7?12:degree<1?-12:0)
    const n={track:w.tracks[0].id,id:'n'+w.notes.length,pitch,beat:t,length:+len.toFixed(4),velocity:+Math.min(.98,velocity).toFixed(3)}
    w.notes.push(n);return n.id
 }
 order.forEach((label,index)=>{
   const {role,start,end}=w.sections[index],ls=parts[label],hook=role==='chorus'
   if(!ls){
     for(let t=start;t<end;t+=4){
       const last=t===b-4,figure=motifs[((t-start)/4+(role==='intro'?0:2))%4]
       const hits=last?[0]:[[0,1,1.5,2.5,3],[.5,1,2,2.5,3.5],[0,.5,1.5,2,3],[0,1.5,2,3]][(seed+t/4)%4]
       hits.forEach((x,i)=>add(t+x,last?1:Number(figure[Math.floor(i*figure.length/hits.length)]),(hits[i+1]??3.91)-x-.035,.59+value(t+x)*.35))
     }
     return
   }
   lyrics.push(ls.join('\n'))
   ls.forEach((line,j)=>{
     assert(/^\p{Script=Han}{4,13}$/u.test(line)&&!knownLyric(line),title+' '+line)
     const at=start+j*phrase,n=line.length
     const strength=value(at+3),dist=hook?0:label==='P'?2:label==='B'?3:1
     const contour=hook?motifs[j]:degreeLines[(seed*5+j*3+dist*2+(label==='D'?1:0))%degreeLines.length]
     const grid=grids[(seed+2*j+dist)%grids.length]
     const hits=Array.from(line,(_,i)=>n>grid.length?Math.round(i*13/(n-1))*.5:grid[Math.round(i*(grid.length-1)/(n-1))]*.5)
     if(wave){
       // On the refrain, keep the first statement's accents on every return.
       const firstHook=w.sections[order.indexOf('H')].start
       const attackStrength=hook?value(firstHook+j*phrase+3):strength
       // Quieter lines enter just after the beat. Peaks push an inner accent forward.
       if(attackStrength<.38&&hits[0]===0&&hits[1]>=1)hits[0]+=.25
       const inner=hits.findIndex((x,i)=>i>0&&x>=3&&x-hits[i-1]>=1)
       if(attackStrength>.64&&inner>0)hits[inner]-=.25
     }
     const release=phrase-(j===ls.length-1?.72:.55)
     // Push a weak syllable towards the following attack and let the preceding vowel ring.
     for(let i=n-1;i>0;i--){
       if(/[的得地了着和与而]/u.test(line[i]))hits[i]=Math.max(hits[i],(hits[i+1]??release)-.5)
     }
     cues.push({at:(at+hits[0])*60/bpm,text:line})
     let prev
     ;[...line].forEach((char,i)=>{
       const t=at+hits[i],level=value(t),last=i===n-1
       let deg=Number(contour[Math.round(i*(contour.length-1)/(n-1))])
       if(!hook){
         if(strength>.54&&i>1)deg++
         if(strength<.3&&deg>2)deg--
         if(label==='P'&&j===1&&i>n-4)deg=[4,5,6][i-n+3]
         if(label==='B'&&j===1&&last)deg=5
       }
       if(hook&&j===3&&last)deg=1
       if(i&&Math.abs(deg-prev)>4&&!last)deg=prev+Math.sign(deg-prev)*3
       if(/[的得地了着和与而]/u.test(char)&&deg>=6)deg=5
       const len=(hits[i+1]??release)-hits[i]
       const velocity=.39+.43*level+(t%2===0?.075:0)
       const notes=[]
       if(last&&len>1.34&&((hook&&j===1)||(label==='P'&&j===0))&&deg<8){
          notes.push(add(t,deg+1,.42,velocity),add(t+.42,deg,len-.42,velocity-.055))
       }else notes.push(add(t,deg,len,velocity))
       prev=deg
       w.words.push({text:char+(last?'\n':''),notes})
     })
   })
 })
 w.words.at(-1).text=w.words.at(-1).text.trim()
 m.lyricDraft=lyrics.join('\n\n')
 const pop={...profileFor(m),date:chart.chart.captured_at.slice(0,10),phrase,units:chart.other_characters.quartiles[1],refrain:chart.repeated_characters.quartiles[1],bpm:chart.bpm_vocal.quartiles[1]}
 m.snapshot={instrument:lead,scene,pop,lyricSource:m.lyricDraft,creativeIntent:scene,interpretation:[scene,w.key,bpm+' BPM'].join(' · '),timeline:moodTimeline(m),inputSignature:moodInputSignature(m),...(wave?{waveform:points}:{})}
 w.arrangement=arrange(w)
 for(const e of w.arrangement.events)e.velocity*=.6+value(e.beat)*.5
 const segments=singingSegments(w,false,true)
 const json=JSON.stringify(segments)
 const digest=createHash('sha256').update(json).digest('hex')
 w.vocal={id:digest.slice(0,16),voiceName:'绮萱 · '+(minor?'夜色':'晴光'),durationMs:Math.round(60000*b/bpm)}
 if(fs.existsSync(dir+'raw.wav')){
   assert.equal(fs.readFileSync(dir+'segments.json','utf8'),json,'声轨已锁定')
   console.log(id,title,'保留已录制的工程')
   continue
 }
 const save=(file,data)=>fs.writeFileSync(dir+file,data)
 save('work.json',JSON.stringify(w))
 save('lyrics.txt','《'+title+'》\n\n'+m.lyricDraft+'\n')
 save('lyrics.lrc','[ti:'+title+']\n'+formatLrc(cues)+'\n')
 save('score.mid',exportMidi(w,workUnitCues(w)))
 save('score.musicxml',vocalMusicXml(w))
 save('production.json',JSON.stringify({id,style,order,cues,review:workProsody(w),digest},null,2))
 save('segments.json',json)
 console.log(id,title,bpm,w.bars,Math.round(60*b/bpm),w.words.length,segments.length)
}
