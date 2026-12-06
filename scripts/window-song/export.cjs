const {chromium}=require("playwright-core"),path=require("node:path"),fs=require("node:fs");
(async()=>{
const {build}=await import('../../apps/desktop/node_modules/vite/dist/node/index.js');
const [{output}]=await build({configFile:false,publicDir:false,build:{write:false,lib:{entry:path.resolve(__dirname,'api.ts'),name:'momo',formats:['iife']},minify:false}});
const dir=process.argv[2];
const mix=process.argv[3]==='--mix';
const master=mix||process.argv[3]==='--band'?undefined:process.argv[3];
const take=mix?process.argv[4]:undefined;
const preset=mix?process.argv[5]:process.argv[4];
const autoMix=!process.argv.includes('--fixed');
const out=mix?'mix.f32':'band.f32';
if(mix&&!take)throw Error('Pass --mix <dry.wav> [default]');
const w=JSON.parse(fs.readFileSync(path.join(dir,'arranged.json'),'utf8'));
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
 const page=await browser.newPage();
 const errors=[];
 page.on('pageerror',e=>errors.push(String(e)));
 page.on('console',e=>{if(['warning','error'].includes(e.type()))errors.push(e.text())});
 await page.route('**/*',async r=>{
  const u=new URL(r.request().url());
  if(master && u.pathname==='/master.wav')return r.fulfill({path:master,contentType:'audio/wav'});
  if(take && u.pathname==='/vocal.wav')return r.fulfill({path:take,contentType:'audio/wav'});
  if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><title>Mix</title>'});
  if(u.pathname==='/pcm'){
   fs.writeFileSync(path.join(dir,out),r.request().postDataBuffer());
   return r.fulfill({body:'ok'})
  }
  if(u.pathname.startsWith('/samples/'))return r.fulfill({path:'apps/desktop/dist'+decodeURIComponent(u.pathname)});
  return r.abort()
 });
 await page.goto('http://localhost/');
 await page.addScriptTag({content:output[0].code});
 if(master){
   const result=await page.evaluate(async ()=>{
     const rate=48000;
     const decoded=await new OfflineAudioContext(2,1,rate)
       .decodeAudioData(await (await fetch('/master.wav')).arrayBuffer());
     let ctx;
     const n=decoded.length, pad=Math.round(.02*rate);
     window.AudioContext=class extends OfflineAudioContext {
       constructor(){super(2,n+pad,rate);ctx=this}
       resume(){return Promise.resolve()}
     };
     momo.volume(1);
     await momo.playMaster(decoded,0,()=>{},()=>{});
     const print=await ctx.startRendering();
     let delta=0;
     for(let c=0;c<2;c++){
       const x=decoded.getChannelData(c),y=print.getChannelData(c);
       for(let i=0;i<n;i++)delta=Math.max(delta,Math.abs(x[i]-y[i+pad]));
     }
     momo.stop();
     return {frames:n,channels:decoded.numberOfChannels,delta};
   });
   console.log(result,errors);
   if(result.delta>2**-22||result.channels!==2||errors.length)throw Error('Master playback mismatch');
   return;
 }
 const stats=await page.evaluate(async ({w,mix,preset,autoMix})=>{
  if(preset==='default'){
    w.mood.band=momo.newBand();
    w.arrangement=momo.arrange(w);
  }
  const rate=48000,sec=w.bars*240/w.bpm;
  let off,time=0,next,events=0;
  const start=AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start=function(...args){events++;return start.apply(this,args)};
  window.AudioContext=class extends OfflineAudioContext {
    constructor(){super(2,Math.ceil((sec+.09)*rate),rate);off=this}
    get currentTime(){return time}
    resume(){return Promise.resolve()}
  }
  window.requestAnimationFrame=f=>{next=f;return 1};
  // Keep the full vocal mix routing and EQ while bouncing only the band.
  const audio=mix?await momo.decodeVocal(await (await fetch('/vocal.wav')).arrayBuffer()):
    new AudioBuffer({length:Math.round(sec*rate),sampleRate:rate,numberOfChannels:1});
  await momo.play(w.notes,w.bpm,{start:0,end:w.bars*4},false,()=>{},()=>{},()=>momo.resolveInstrument(w.mood.instrument),
   {audio,vocalLevel:.85,accompanimentLevel:.56,bandTrimDb:mix?undefined:0,autoMix},momo.backingFor(w));
  let finish;
  for(let at=0;at<sec;at+=4){
   const pause=at+4<sec?off.suspend(at+4):null;
   for(;time<=Math.min(at+4,sec+.2);time+=.1){
    if(!next)break;
    const f=next;next=null;f();await Promise.resolve()
   }
   if(!at)finish=off.startRendering();else await OfflineAudioContext.prototype.resume.call(off);
   if(pause)await pause;
  }
  const buffer=await finish;
  const n=Math.round(sec*rate),data=new Float32Array(n*2);
  for(const c of [0,1]){
   const samples=buffer.getChannelData(c);
   // The engine starts at 50 ms. Web Audio's compressor adds 6 ms.
   for(let i=0;i<n;i++)data[2*i+c]=samples[Math.round(.056*rate)+i];
  }
  await fetch('/pcm',{method:'POST',body:data.buffer});
  return {events,expected:w.notes.length+w.arrangement.events.length+1,duration:audio.duration,sec};
 },{w,mix,preset,autoMix});
 console.log(stats,errors);
 if(stats.events!==stats.expected||errors.length)throw Error('playback check failed')
}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
