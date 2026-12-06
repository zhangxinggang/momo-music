import test from "node:test";
import assert from "node:assert/strict";
import { newBand } from "../music-core/arrangement.ts";
import { play, playMaster, prepareInstrument, stop, vocalBalance } from "./index.ts";
import { applyCurve, vocalProfile } from "./vocal-profile.ts";

test("automatic balance matches active phrases, keeps rests clear and leaves loudness contrast", () => {
  const make = (values, inverted = false) => {
    const samples = Float32Array.from({length:values.length*100}, (_,i)=>values[Math.floor(i/100)]*(i%2 ? -1 : 1));
    return {sampleRate:1000, length:samples.length, numberOfChannels:inverted ? 2 : 1,
      getChannelData:c => c ? samples.map(x=>-x) : samples};
  };
  assert.equal(vocalProfile(make(Array(60).fill(0))),null);
  assert.equal(vocalProfile(make([.2,...Array(20).fill(0)])),null);
  const levels = [0,0,0,0,0,0,.04,.04,.04,.04,.04,.08,.08,.08,.08,.08,0,0,0,0,0];
  const audio = make(levels);
  const a = vocalProfile(audio);
  const b = vocalProfile(make(levels.map(x=>2*x),true));
  assert.equal(vocalProfile(audio),a);
  assert.ok(Math.abs(a.gain[8] - 2*b.gain[8])<1e-6);
  assert.ok(a.gain[8] > a.gain[13] && a.gain[8] < 2*a.gain[13]);
  assert.ok(a.presence[9]<-2 && a.presence[1]===0 && a.presence.at(-1)===0);
  assert.ok(a.gain[0] <= a.gain[8]);
});

test("gain automation starts inside a phrase and ends before the loop wraps", () => {
  const events = [];
  const param = {setValueAtTime:(v,t)=>events.push([v,t]),linearRampToValueAtTime:(v,t)=>events.push([v,t])};
  applyCurve(param,Float32Array.of(1,2,4,6,8),3,.2,.11);
  assert.deepEqual(events,[[3,3],[4,3.05]]);
});

test("full-band balance is bounded and never changes vocal-only or instrument-only playback", () => {
  const levels = {vocalLevel:.85,accompanimentLevel:.56};
  const unity = {band:1,voice:1,equalize:false};
  for (const mode of ["off","rhythm",undefined]) assert.deepEqual(vocalBalance(levels,mode),unity);
  for (const silent of ["vocalLevel","accompanimentLevel"])
    assert.deepEqual(vocalBalance({...levels,[silent]:0},"band"),unity);
  for (const [bandTrimDb,expected] of [[undefined,0],[NaN,0],[4.5,4.5],[22,9],[-1,0]]) {
    const {band,voice,equalize}=vocalBalance({...levels,bandTrimDb},"band");
    assert.ok(equalize && 20*Math.log10(band) <= 5.0001);
    assert.ok(Math.abs(20*Math.log10(band/voice)-expected)<.001);
  }
});

test("switching instruments replaces held and queued notes on the same clock, without restarting vocals", async () => {
  const started = [];
  const gains = [];
  let clock, nextFrame;
  const node = () => ({ connect: target => target, disconnect() {} });
  const param = () => ({
    setValueAtTime() {}, linearRampToValueAtTime() {}, cancelAndHoldAtTime() {}, setTargetAtTime(value) { this.value = value; },
  });
  // This test runs in its own Node test process. Drive the audio clock independently of the frames.
  globalThis.AudioContext = class {
    constructor() { clock = this; }
    currentTime = 0;
    resume() {}
    decodeAudioData(url) { return url; }
    createGain() {
      const gain = param();
      gains.push(gain);
      return { ...node(), gain };
    }
    sampleRate = 24000;
    createBuffer(_, count, rate) { return {duration:count/rate,getChannelData:()=>new Float32Array(count)}; }
    createStereoPanner() { return { ...node(), pan: param() }; }
    createBiquadFilter() { return { ...node(), gain: param(), frequency: param() }; }
    createAnalyser() { return node(); }
    createDynamicsCompressor() {
      return { ...node(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() };
    }
    createBufferSource() {
      return {
        ...node(), playbackRate: param(),
        start(at, offset) { this.at = at; this.offset = offset; started.push(this); },
        stop(at) { this.stopAt = at; },
      };
    }
  };
  globalThis.fetch = async url => ({ ok: true, arrayBuffer: () => url });
  globalThis.requestAnimationFrame = fn => { nextFrame = fn; return 1; };
  globalThis.cancelAnimationFrame = () => { nextFrame = undefined; };

  let selected = "acoustic_piano";
  const ticks = [];
  await play([
    { pitch: 60, beat: 1, length: 1, velocity: .8 },
    { pitch: 64, beat: 1.5, length: .5, velocity: .7 },
    { pitch: 65, beat: 2, length: .5, velocity: .7 },
  ], 60, { start: 1, end: 3 }, false, beat => ticks.push(beat), () => assert.fail("early end"),
  () => selected, { audio: { duration: 3 }, vocalLevel: .8, accompanimentLevel: .7 });
  await prepareInstrument("violin");
  clock.currentTime = .4;
  nextFrame();
  await Promise.resolve();
  const [vocal, held, queued] = started;
  assert.equal(queued.at, .55);
  selected = "violin";
  clock.currentTime = .42;
  nextFrame();
  await Promise.resolve();
  assert.equal(started.length, 5);
  assert.equal(vocal.stopAt, undefined);
  assert.ok(held.stopAt < .5 && queued.stopAt < queued.at);
  assert.deepEqual(started.slice(3).map(s => s.at), [.42, .55]);
  clock.currentTime = .95;
  nextFrame();
  await Promise.resolve();
  assert.equal(started.length, 6);
  assert.equal(started[5].at, 1.05);
  for (const source of started.slice(3)) assert.match(source.buffer, /\/gm\/violin\//);
  assert.ok(ticks.every((beat, i) => !i || beat > ticks[i - 1]));
  stop();
  assert.equal(nextFrame, undefined);

  // Perform uses seconds (60 BPM) while the saved backing is in beats at score tempo.
  for (const bpm of [60,98,128,170]) {
    const beat = 60/bpm;
    const band = newBand("rhythm");
    const voice = { duration: 200 };
    const events = [
      { part:"bass", beat:0, pitch:36, length:2, velocity:.5 },
      { part:"drums", beat:0, pitch:36, length:2, velocity:.6 },
      { part:"drums", beat:1, pitch:bpm===98?39:38, length:1, velocity:.4 },
      { part:"bass", beat:2, pitch:38, length:1, velocity:.6 },
      { part:"drums", beat:2, pitch:36, length:1, velocity:.6 },
    ];
    started.length=0;
    const first = clock.currentTime + .05;
    await play([],60,{start:beat,end:3*beat},true,()=>{},()=>assert.fail("loop ended"),()=>selected,
      {audio:voice,vocalLevel:1,accompanimentLevel:1},{bpm,key:"C 大调",band,arrangement:{events}});
    assert.equal(started.length,3,"sustain and snare at seek, no retrigger of earlier kick");
    assert.equal(started[0].buffer,voice);
    assert.ok(Math.abs(started[2].buffer.duration - (bpm===98 ? .27 : .17)) < 1.01/clock.sampleRate);
    assert.ok(started.every(s=>s.at===first));
    band.mix.bass.solo=true;
    clock.currentTime=first+beat-.12;
    nextFrame();
    assert.equal(started.length,5);
    assert.ok(Math.abs(started[3].at-(first+beat))<1e-8);
    assert.equal(started[3].at,started[4].at);
    assert.equal(gains.at(-6).value,0,"solo silences the foreground bus");
    clock.currentTime=first+2*beat+.001;
    nextFrame();
    assert.equal(started.filter(s=>s.buffer===voice).length,2);
    stop();
  }

  started.length=0;
  for(const options of [{bandTrimDb:0},{bandTrimDb:4},{autoMix:false},{vocalLevel:0},{accompanimentLevel:0}]) {
    const audio={ duration:3, get sampleRate() { assert.fail("bypassed take was analyzed"); } };
    await play([],60,{start:0,end:3},false,()=>{},()=>{},()=>selected,
      {audio,vocalLevel:.85,accompanimentLevel:.56,...options},
      {bpm:60,key:"C",band:newBand(),arrangement:{events:[]}});
    stop();
  }
  started.length=0;
  const print={duration:181.132};
  let finished=false, cursor;
  await playMaster(print,144.906,t=>cursor=t,()=>finished=true);
  assert.equal(started.length,1);
  assert.equal(started[0].buffer,print);
  assert.equal(started[0].offset,144.906);
  clock.currentTime=started[0].at+1;
  nextFrame();
  assert.equal(cursor,145.906);
  clock.currentTime+=40;
  nextFrame();
  assert.ok(finished);
  stop();
});
