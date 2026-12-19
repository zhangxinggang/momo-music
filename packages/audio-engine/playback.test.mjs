import test from "node:test";
import assert from "node:assert/strict";
import { newBand } from "../music-core/arrangement.ts";
import { play, prepareInstrument, stop } from "./index.ts";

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
        start(at) { this.at = at; started.push(this); },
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
      { part:"drums", beat:1, pitch:38, length:1, velocity:.4 },
      { part:"bass", beat:2, pitch:38, length:1, velocity:.6 },
      { part:"drums", beat:2, pitch:36, length:1, velocity:.6 },
    ];
    started.length=0;
    const first = clock.currentTime + .05;
    await play([],60,{start:beat,end:3*beat},true,()=>{},()=>assert.fail("loop ended"),()=>selected,
      {audio:voice,vocalLevel:1,accompanimentLevel:1},{bpm,key:"C 大调",band,arrangement:{events}});
    assert.equal(started.length,3,"sustain and snare at seek, no retrigger of earlier kick");
    assert.equal(started[0].buffer,voice);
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
});
