import test from "node:test";
import assert from "node:assert/strict";
import { seconds } from "./index.ts";
import { activeCurve, curveHeight, moodCubics, moodInputSignature, moodTimeline,
  redrawWaveform, scoreDrawing, snapshotDrawing, syncPerformanceCurve } from "./mood-curve.ts";
import { composeMoodScore, moodPrompt, newMoodWork, parseMoodScore, planMoodScore } from "./mood.ts";
import { composeLyricScore, lyricScorePrompt, parseLyricScore, planLyricScore } from "./lyric-score.ts";
import { fitSongLyrics, localSongLyrics, parseSongLyrics, planLyrics, songLyricPrompt } from "./lyrics.ts";
import { arrange, arrangementForSave } from "./arrangement.ts";

const request = text => JSON.parse(text.split("\n").at(-1));
const mean = (items, key) => items.reduce((sum, item) => sum + item[key], 0) / items.length;
const envelope = (from = .1, to = .9) => [
  { x: 0, y: from }, { x: .48, y: from }, { x: .52, y: to }, { x: 1, y: to },
];

function waveSong() {
  const work = newMoodWork("acoustic_piano");
  Object.assign(work.mood, {
    durationSeconds: 60, drawMode: "waveform", waveform: envelope(),
    curve: envelope(1, 0), bands: [{ categoryId: "sad", low: 0, high: 1 }],
  });
  return work;
}

test("waveform and state drawings are independent, including legacy signatures and automatic analysis", () => {
  const work = waveSong(), d = work.mood;
  const signature = moodInputSignature(d);
  assert.equal(activeCurve(d), d.waveform);
  assert.ok(moodTimeline(d).every(p => !p.category));
  const snapshot = { ...snapshotDrawing(d), instrument: d.instrument, interpretation: "", autoCurve: true };
  d.snapshot = snapshot;
  syncPerformanceCurve(work);
  assert.deepEqual(d.curve, envelope(1, 0));
  assert.deepEqual(d.waveform, envelope());
  d.bands[0].categoryId = "happy";
  d.curve[0].y = .75;
  assert.equal(moodInputSignature(d), signature);
  d.waveform[0].y = .6;
  assert.notEqual(moodInputSignature(d), signature);
  assert.equal(snapshot.waveform[0].y, .1);
  d.drawMode = "state";
  assert.deepEqual(activeCurve(scoreDrawing(d)), envelope());
  const legacy = JSON.stringify([d.curve, [[0, 1, "开心"]], d.scene, d.durationSeconds, d.instrument]);
  assert.equal(moodInputSignature(d), legacy);
  assert.equal(activeCurve(d), d.curve);
  delete d.drawMode;
  delete d.waveform;
  assert.equal(moodInputSignature(d), legacy);
  assert.equal(moodTimeline(d)[0].category, "开心");
  d.snapshot = { instrument: d.instrument, interpretation: "" };
  d.drawMode = "waveform";
  assert.equal(activeCurve(scoreDrawing(d)), d.curve);
});

test("a second stroke replaces only its passage and preserves a single ordered envelope", () => {
  const old = [{ x: .05, y: .2 }, { x: .95, y: .2 }];
  const stroke = [{ x: .45, y: .3 }, { x: .5, y: 1 }, { x: .54, y: .6 }];
  const changed = redrawWaveform(old, stroke);
  assert.equal(old.length, 2);
  assert.ok(changed.every((p, i) => !i || p.x > changed[i - 1].x));
  const path = moodCubics(changed);
  assert.equal(curveHeight(path, .5), 1);
  for (const x of [.1, .4, .6, .9]) assert.ok(Math.abs(curveHeight(path, x) - .2) < 1e-8);
  assert.equal(curveHeight(path, .99), undefined);
  assert.deepEqual(redrawWaveform(changed, envelope()), envelope());
  const ramp = [{ x: 0, y: .1 }, { x: 1, y: .95 }];
  const edited = redrawWaveform(ramp, [{ x: .8, y: .1 }, { x: .9, y: .1 }]);
  assert.ok(Math.abs(curveHeight(moodCubics(edited), .5) - .525) < 1e-8);
});

function checkScore(score, secondsExpected) {
  assert.ok(Math.abs(seconds(score) - secondsExpected) < 1e-7);
  assert.ok(score.notes.length);
  for (const [i, n] of score.notes.entries()) {
    assert.ok(n.pitch >= 55 && n.pitch <= 76 && Number.isInteger(n.pitch));
    assert.ok(n.velocity > 0 && n.velocity <= 1);
    assert.ok(n.length > 0 && n.beat + n.length <= (score.notes[i + 1]?.beat ?? score.bars * 4) + 1e-8);
  }
}

test("the same tempo and model motif follow opposing drawings in dynamics, register and rhythm", () => {
  const { mood } = waveSong();
  for (const reverse of [false, true]) {
    mood.waveform = reverse ? envelope(.9, .1) : envelope();
    mood.gridMode = reverse ? "production" : "practice";
    const plan = planMoodScore(mood, "120 BPM");
    const prompt = request(moodPrompt(mood, "120 BPM", "钢琴", false, plan));
    assert.equal(prompt.drawMode, "waveform");
    assert.equal(prompt.curve[0][1], mood.waveform[0].y);
    assert.ok(prompt.sections.every(s => s.moods.every(m => !m.emotion)));
    const reply = JSON.stringify({ key: "C 大调", interpretation: "轻声起唱", sections: plan.sections.map(s => ({
      id: s.id, notes: [0, 2, 4, 6, 8, 10, 12, 14].map(beat => [beat, 64, 1, .6]),
    })) });
    for (const score of [composeMoodScore(mood, "t", "120 BPM", plan), parseMoodScore(reply, mood, "t", plan)]) {
      checkScore(score, 60);
      assert.ok(score.notes.every(n => n.beat % plan.grid === 0));
      const path = moodCubics(mood.waveform);
      const level = n => curveHeight(path, n.beat / (score.bars * 4));
      const low = score.notes.filter(n => level(n) < .2), high = score.notes.filter(n => level(n) > .8);
      assert.ok(mean(high, "pitch") > mean(low, "pitch") + 5);
      assert.ok(mean(high, "velocity") > mean(low, "velocity") + .35);
    }
  }
  const counts = [.1, .9].map(y => composeMoodScore({ ...mood, waveform: envelope(y, y) }, "t", "120 BPM").notes.length);
  assert.ok(counts[1] > counts[0]);
});

test("a fixed phrase gets shorter local words in the valley and a singable peak position in the model request", () => {
  const notes = Array.from({ length: 10 }, (_, i) => ({
    id: "n" + i, track: "v", beat: i * .5, length: .5, pitch: 60, velocity: .6,
  }));
  const context = { bpm: 100, key: "C 大调" };
  const result = [.1, .9].map(level => {
    const curve = envelope(level, level);
    const slots = planLyrics(notes, [], { drawMode: "waveform", curve, timeline: moodTimeline({ curve }), beats: 5 });
    const phrase = request(songLyricPrompt(slots, "", context)).phrases[0];
    assert.equal(phrase.waveform.level, level);
    const local = localSongLyrics(slots, "", context);
    const lines = [...local].map(([slot, text]) => ({ slot, text }));
    const fitted = fitSongLyrics(slots, parseSongLyrics(JSON.stringify({ lines }), slots));
    assert.deepEqual(fitted.words.flatMap(w => w.notes), notes.map(n => n.id));
    return { target: phrase.target, length: fitted.words.length };
  });
  assert.ok(result[0].target < result[1].target && result[0].length < result[1].length);
  const curve = [{ x: 0, y: .1 }, { x: .8, y: .9 }, { x: 1, y: .1 }];
  const slots = planLyrics(notes, [], { drawMode: "waveform", curve, timeline: moodTimeline({ curve }), beats: 5 });
  const peak = request(songLyricPrompt(slots, "", context)).phrases[0];
  assert.equal(peak.peakSyllable, Math.ceil(9 * peak.target / 10));
});

test("lyric-first composition preserves every supplied syllable while following the wave", () => {
  const { mood } = waveSong();
  mood.durationSeconds = 17;
  const text = "风吹乱了信纸\n我慢慢把它摊平\n\n灯亮了\n你还站在那儿";
  const plan = planLyricScore(mood, text, "117 BPM");
  const prompt = request(lyricScorePrompt(plan, "", ""));
  assert.equal(prompt.drawMode, "waveform");
  assert.ok(prompt.phrases[0].moods[0].endBeat > 0);
  const reply = JSON.stringify({ key: "C 大调", interpretation: "轻声起唱", phrases: plan.phrases.map(p => ({
    id: p.id, notes: p.units.map((_, i) => [i * .5, 62, .5, .6]),
  })) });
  for (const score of [composeLyricScore(plan, "v"), parseLyricScore(reply, plan, "v")]) {
    checkScore(score, 17);
    assert.equal(score.words.map(w => w.text).join(""), text.replace("\n\n", "\n"));
    const sung = score.words.map(w => score.notes.find(n => n.id === w.notes[0]));
    assert.ok(sung.every(Boolean));
    assert.ok(sung.at(-1).velocity > sung[0].velocity + .35);
    assert.ok(sung.at(-1).pitch > sung[0].pitch);
  }
});

test("the backing band follows the saved waveform until the edited draft is generated again", () => {
  const work = waveSong();
  Object.assign(work, composeMoodScore(work.mood, "t", "120 BPM"));
  work.mood.snapshot = { ...snapshotDrawing(work.mood), instrument: work.mood.instrument, interpretation: "" };
  work.arrangement = arrange(work);
  const events = work.arrangement.events.filter(n => n.part === "bass");
  assert.ok(mean(events.filter(n => n.beat > 64), "velocity") > mean(events.filter(n => n.beat < 55), "velocity"));
  work.mood.waveform = envelope(.9, .1);
  assert.equal(arrangementForSave(work), work.arrangement);
  Object.assign(work.mood.snapshot, snapshotDrawing(work.mood));
  assert.notEqual(arrangementForSave(work).source, work.arrangement.source);
});
