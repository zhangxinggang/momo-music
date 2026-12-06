const fs=require("node:fs"),assert=require("node:assert/strict"),path=require('node:path');
const {chromium} = require('playwright-core');
const album=path.resolve(process.env.MOMO_ALBUM || "outputs/tide");
const capture=process.env.MOMO_BAND_CAPTURE;
if(capture) fs.mkdirSync(capture,{recursive:true});
const folder=n=>path.join(album,String(n).padStart(2,'0'));
const files=Array.from({length:20},(_,i)=>fs.existsSync(path.join(folder(i+1),'studio.json'))?JSON.parse(fs.readFileSync(path.join(folder(i+1),'studio.json'))):null);
const loadTrack=w=>process.env.MOMO_STAGE ? path.join(folder(files.findIndex(f=>f?.id===w.id)+1),w.vocal.id+".wav") : path.join(process.env.LOCALAPPDATA,"studio.momo.music","singing","takes",w.id,w.vocal.id+".wav");
(async()=>{
 const {preview}=await import('../../apps/desktop/node_modules/vite/dist/node/index.js');
 const srv=await preview({configFile:false,root:'apps/desktop',preview:{host:"127.0.0.1",port:4485,strictPort:true}});
 const browser=await chromium.launch({channel:"chrome",headless:true,args:['--autoplay-policy=no-user-gesture-required']});
 const errors=[];
 try{
 async function setup(records,render){
  const p=await browser.newPage({viewport:{width:1340,height:850}});
  p.setDefaultTimeout(90000);
  p.on("pageerror",e=>errors.push(String(e)));
  p.on('console',x=>{if(x.text().includes('回退到钢琴'))errors.push(x.text());if(x.type()==='warning'||x.type()==='error'||x.text().startsWith('render'))console.log("web",x.text().slice(0,170))});
  await p.route('**/__works/**',async r=>{
    const u=new URL(r.request().url());
    if(u.pathname==='/__works/track'){
      const w=records.find(w=>w.id===u.searchParams.get('id')&&w.vocal.id===u.searchParams.get("take"));
      return r.fulfill({path:loadTrack(w),contentType:'audio/wav'});
    }
    if(u.pathname==='/__works/save'){
      const output=capture?path.join(capture,render+'.f32'):path.join(folder(render),'完整混音.wav');
      fs.writeFileSync(output,r.request().postDataBuffer());
      return r.fulfill({body:"done"});
    }
    const size=Number(u.searchParams.get('size')),page=Math.max(1,Math.min(Math.ceil(records.length/size),Number(u.searchParams.get('page'))));
    return r.fulfill({json:{page,total:records.length,works:records.slice((page-1)*size,page*size)}});
  });
  await p.addInitScript(({render,sec,capture})=>{
    window.isTauri=true;
    window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:async(cmd,args)=>{
      if(cmd==='list_record_page')return (await fetch('/__works/page?'+new URLSearchParams(args))).json();
      if(cmd==='load_singing')return (await fetch('/__works/track?id='+args.workId+'&take='+args.takeId)).arrayBuffer();
      if(cmd==='list_model_history')return {notes:[],words:[]};
      return [];
    }};
    const start=AudioBufferSourceNode.prototype.start;
    window.events=[];
    AudioBufferSourceNode.prototype.start=function(...args){
      window.events.push([this.buffer.duration,...args]);
      // Keep the voice in the scheduler so its mix settings still affect the band.
      if(capture && this.buffer.duration>180)this.disconnect();
      return start.apply(this,args)
    };
    if(render){
      let playhead=0;
      window.AudioContext=class extends OfflineAudioContext{
        constructor(){super(2,Math.ceil((sec+.065)*24000),24000);window.off=this}
        createDynamicsCompressor(){
          if(!capture)return super.createDynamicsCompressor();
          const bypass=this.createGain();
          for(const key of ['threshold','knee','ratio','attack','release'])bypass[key]={value:0};
          return bypass
        }
        get currentTime(){return playhead}
        resume(){return Promise.resolve()}
      };
      const raf=window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame=(callback)=>{
        if(String(callback).includes('requestAnimationFrame')&&String(callback).includes('currentTime')&&window.off){
          window.next=callback;return -1;
        }
        return raf(callback)
      };
      window.bounce=async()=>{
        let finish;
        for(let step=0;step<sec;step+=4){
         const later=step+4<sec;
         const pause=later?window.off.suspend(step+4):null;
         for(;playhead<=(later?step+4:sec+.20);playhead+=.125){
          const f=window.next;
          if(!f)break;
          window.next=null;
          f();await Promise.resolve();
        }
        if(!step)finish=window.off.startRendering();else await OfflineAudioContext.prototype.resume.call(window.off);
        if(pause)await pause;
        }
        if(playhead<sec)throw Error('early end at '+playhead);
        const result=await finish; console.log('rendered',Date.now());
        const l=result.getChannelData(0),r=result.getChannelData(1);
        const n=Math.round(sec*24000),b=new ArrayBuffer(44+n*4),v=new DataView(b);
        const label=(o,s)=>[...s].forEach((c,i)=>v.setUint8(o+i,c.charCodeAt(0)));
        label(0,'RIFF');v.setUint32(4,n*4+36,true);label(8,'WAVEfmt ');v.setUint32(16,16,true);
        v.setUint16(20,1,true);v.setUint16(22,2,true);v.setUint32(24,24000,true);v.setUint32(28,96000,true);
        v.setUint16(32,4,true);v.setUint16(34,16,true);label(36,'data');v.setUint32(40,n*4,true);
        let peak=0,total=0;
        for(let i=0;i<n;i++){let j=i+1344;peak=Math.max(peak,Math.abs(l[j]),Math.abs(r[j]));total+=l[j]**2+r[j]**2}
        const gain=.94/peak;
        for(let i=0;i<n;i++){let j=i+1344;v.setInt16(44+i*4,l[j]*gain*32767,true);v.setInt16(46+i*4,r[j]*gain*32767,true)}
        let body=b;
        if(capture){
          // AudioContext starts at 50 ms. No compressor lookahead in this pass.
          const stereo=new Float32Array(2*n);
          for(let i=0;i<n;i++){stereo[2*i]=l[i+1200];stereo[2*i+1]=r[i+1200]}
          body=stereo.buffer;
        }
        await fetch('/__works/save',{method:'POST',body});
        return {n,peak,rms:Math.sqrt(total/n/2),events:window.events.length,vocals:window.events.filter(e=>e[0]>180),last:Math.max(...window.events.map(e=>e[1]))}
      }
    }
  },{render,capture:!!capture,sec:records[0].bars*240/records[0].bpm});
  await p.goto('http://127.0.0.1:4485/');
  await p.locator('nav button:has-text("我的记录")').click();
  await p.locator('.record-list article').first().waitFor();
  return p;
 }
 {
   for(let id of process.argv.slice(2).map(Number)){
     const w=files[id-1],out=path.join(folder(id),'完整混音.wav');
     if(!w||!fs.existsSync(path.join(folder(id),'studio.json'))||!fs.existsSync(loadTrack(w)))continue;
     if(!capture && fs.existsSync(out)&&fs.existsSync(path.join(folder(id),'playback.json'))&&JSON.parse(fs.readFileSync(path.join(folder(id),'playback.json'))).take===w.vocal.id)continue;
     const p=await setup([{...w,updated:1}],id);
     await p.locator('article .record-actions button').first().click();
     await p.waitForFunction(()=>window.next&&window.events.some(e=>e[0]>180),null,{polling:200,timeout:45000});
     console.log(id,'scheduling',new Date());const data=await p.evaluate(()=>window.bounce());
     console.log(new Date(),id,w.title,data.events,w.notes.length+w.arrangement.events.length+1,data.peak,data.rms,data.last,data.vocals);
     assert.equal(data.vocals.length,1);
     assert.equal(data.events,w.notes.length+w.arrangement.events.length+1);
     const receipt=capture?path.join(capture,id+'.play.json'):path.join(folder(id),'playback.json');
     fs.writeFileSync(receipt,JSON.stringify({...data,take:w.vocal.id}));
     await p.close();
   }
 }
 assert.deepEqual(errors,[]);
 }finally{await browser.close();srv.httpServer.close()}
})().catch(err=>{console.error(err);process.exit(1)});
