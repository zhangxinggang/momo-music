import test from "node:test";
import assert from "node:assert/strict";
import { applyPop, profileFor } from "./pop.ts";
import {
  newWork,
  parseNotes,
  parseModelResult,
  parseWords,
  wordPrompt,
  parseLyricLines,
  alignLyricLines,
  notePrompt,
  pitchOf,
  seconds,
} from "./index.ts";
import { composeMoodScore, moodPrompt, newMoodWork, parseMoodScore, planMoodScore, previewMoodBpm } from "./mood.ts";
import { curveHeight, moodBandPlacement, moodCubics, moodInputSignature, moodTimeline, reorderMoodBands } from "./mood-curve.ts";
import { composeLyricScore, lyricScorePrompt, parseLyricScore, parsePolishedLyrics, planLyricScore, polishLyricPrompt } from "./lyric-score.ts";
import { fitSongLyrics, localSongLyrics, parseSongLyrics, planLyrics, songLyricPrompt, suppliedLyricLines } from "./lyrics.ts";
import { automaticOctave, mandarinPhones, singingForVoice, singingSegments } from "./singing.ts";
import keyboard from "../../src/config/notes.js";
import manualCatalog from "../../src/config/scoremanual.js";
import xmlCatalog from "../../src/config/scorexml.js";
import midiCatalog from "../../src/config/scoremidi.js";
import numberedCatalog from "../../src/config/scorenum.js";
import { practiceLyric } from "../../apps/desktop/src/practice-lyrics.ts";
import { publicDomainLyrics } from "../../apps/desktop/src/public-domain-lyrics.ts";

test("vocal MusicXML spells a five-sixteenth hold with a tie and a single lyric", () => {
  const work = newWork();
  work.bars = 1;
  work.notes = [{ id: "held", track: work.tracks[0].id, beat: 0, length: 1.25, pitch: 60, velocity: .7 }];
  work.words = [{ id: "syllable", text: "灯", notes: ["held"] }];
  const xml = vocalMusicXml(work);
  assert.match(xml, /<duration>480<\/duration><tie type="start"\/><voice>1<\/voice><type>quarter<\/type>/);
  assert.match(xml, /<duration>120<\/duration><tie type="stop"\/><voice>1<\/voice><type>16th<\/type>/);
  assert.equal(xml.split("<text>灯</text>").length - 1, 1);
});

test("curve score rejects out-of-range notes and keeps stable lyric references", () => {
  const w = newWork(),
    t = w.tracks[0],
    span = { start: 4, end: 8 };
  t.curves.push({
    id: "line",
    points: [
      { beat: 4, pitch: 60 },
      { beat: 6, pitch: 72 },
      { beat: 8, pitch: 64 },
    ],
  });
  assert.match(notePrompt(w, span), /\[6,72\]/);
  const row = { track: t.id, pitch: 60, length: 1, beat: 4, velocity: 0.7 };
  const result = (n) => JSON.stringify({ notes: [n] });
  const notes = parseNotes(result(row), w, span);
  assert.throws(() => parseNotes(result({ ...row, beat: 8 }), w, span));
  assert.throws(() =>
    parseNotes(result({ ...row, track: "unknown" }), w, span),
  );
  const words = [{ text: "雨", notes: [notes[0].id] }];
  assert.deepEqual(parseWords(JSON.stringify({ words }), notes), words);
  assert.throws(() =>
    parseWords(JSON.stringify({ words: [...words, ...words] }), notes),
  );
  assert.equal(pitchOf("C4"), 60);
  assert.equal(pitchOf("Bb3"), 58);
});


test("reads fenced and inline music JSON after a model explanation", () => {
  const work = newWork();
  const track = work.tracks[0];
  track.curves.push({ id: "line", points: [{ beat: 0, pitch: 60 }, { beat: 2, pitch: 62 }] });
  const span = { start: 0, end: 4 };
  const raw = JSON.stringify({
    notes: [{ track: track.id, pitch: 60, length: 1, beat: 0, velocity: 0.7 }],
  });
  const notes = parseNotes("曲线分析。\n\n```json\n" + raw + "\n```\n说明结束。", work, span);
  assert.equal(notes.length, 1);
  const words = [{ text: "风{过}田野", notes: [notes[0].id] }];
  assert.deepEqual(parseWords("以下为结果：" + JSON.stringify({ words }) + "。", notes), words);
  assert.throws(() => parseNotes("输出未完成：" + raw.slice(0, -1), work, span), SyntaxError);
});

test("recognizes intact music objects in prose with reordered keys and rejects standalone note fragments", () => {
  const arrangement = {
    bpm: 92, interpretation: "在 {回响} 处收束",
    sections: [{ role: "intro", notes: [[0, 60, 1, 0.6]] }],
  };
  const raw = JSON.stringify(arrangement);
  assert.deepEqual(parseModelResult("原始说明：" + raw + "。", "sections"), arrangement);
  assert.throws(() => parseModelResult(raw.slice(0, -1), "sections"), SyntaxError);
  assert.throws(() => parseModelResult("[104,64,1,0.6],[105,67", "sections"), SyntaxError);
});

test("lyrics use a compact melody sample and align complete lines with unique note onsets", () => {
  const melody = Array.from({ length: 175 }, (_, i) => ({
    id: `original-id-${i}`, track: "melody", beat: i * 1.25, pitch: 62 + i % 9, length: 1, velocity: 0.8,
  }));
  const chord = { ...melody[0], id: "lower-chord-note", pitch: 48 };
  const notes = [chord, ...melody];
  const prompt = wordPrompt(notes, "请生成配词", { bpm: 76, key: "A 小调", scene: "深夜独处" });
  const request = JSON.parse(prompt.split("\n").at(-1));
  assert.equal(request.onsetCount, 175);
  assert.equal(request.melody.length, 24);
  assert.equal(request.melody.at(-1)[0], melody.at(-1).beat);
  assert.equal(request.scene, "深夜独处");
  assert.doesNotMatch(prompt, /original-id-|lower-chord-note/);
  assert.throws(() => parseLyricLines('[{"text":'), SyntaxError);
  assert.throws(() => parseLyricLines('{"lines":["",null]}'), /格式无效/);
  const lines = parseLyricLines('{"lines":["雨落在回家的路上。","I\'ll wait for you."]}');
  const words = alignLyricLines(lines, notes);
  assert.equal(words.map(word => word.text).join(""), lines.join("\n"));
  assert.deepEqual(words.flatMap(word => word.notes), melody.map(note => note.id));
  assert.deepEqual(alignLyricLines(lines, melody.slice(0, 1)), [
    { text: lines.join("\n"), notes: [melody[0].id] },
  ]);
});

test("mood input keeps peaks and partial coverage, with separate scene and creative intent", () => {
  const work = newMoodWork("acoustic_piano");
  assert.equal(work.mood.durationSeconds, 180);
  work.mood.scene = "雨后回家";
  work.mood.curve = [{ x: 0.1, y: 0.2 }, { x: 0.115, y: 0.9 }, { x: 0.12, y: 0.3 }, { x: 0.8, y: 0.4 }];
  const request = JSON.parse(moodPrompt(work.mood, "结尾留白", "原声钢琴").split("\n").at(-1));
  assert.equal(request.scene, "雨后回家");
  assert.equal(request.intent, "结尾留白");
  assert.equal(request.instrument, "原声钢琴");
  assert.deepEqual(request.curve[0], [0.1, 0.2]);
  assert.deepEqual(request.curve.at(-1), [0.8, 0.4]);
  assert.ok(request.curve.some(([x, y]) => x === 0.115 && y === 0.9));
  const retry = moodPrompt(work.mood, "结尾留白", "原声钢琴", true);
  assert.deepEqual(JSON.parse(retry.split("\n").at(-1)), { ...request, retry: true });
  assert.match(retry, /每段写 4–8 个音符/);
});

test("optional mood bands use the same smooth curve and leave the rest of the timeline free", () => {
  const { mood } = newMoodWork("acoustic_piano");
  mood.curve = [{ x: .1, y: .1 }, { x: .45, y: .9 }, { x: .9, y: .1 }];
  assert.equal(moodTimeline(mood).every(part => !part.category), true);
  const calm = moodBandPlacement([], "calm", .5, .24, .01);
  const happy = moodBandPlacement([calm], "happy", .53, .24, .01);
  assert.ok(happy.low - calm.high >= .009 || calm.low - happy.high >= .009);
  assert.ok(Math.abs(happy.high - happy.low - .24) < 1e-8);
  mood.bands = [calm];
  const timeline = moodTimeline(mood);
  const cubics = moodCubics(mood.curve);
  assert.equal(timeline[0].start, .1);
  assert.equal(timeline.at(-1).end, .9);
  const tagged = timeline.filter(part => part.category);
  assert.deepEqual(tagged.map(part => part.category), ["平静", "平静"]);
  for (const part of tagged) {
    assert.ok(Math.abs(curveHeight(cubics, part.start) - part.from) < 1e-8);
    assert.ok(Math.abs(curveHeight(cubics, part.end) - part.to) < 1e-8);
  }
  assert.ok(curveHeight(cubics, .44) < .9 && curveHeight(cubics, .46) < .9);
  const saved = JSON.parse(JSON.stringify({ ...mood, snapshot: { timeline, inputSignature: moodInputSignature(mood) } }));
  saved.categories = [{ id: "calm", name: "安心" }];
  assert.notEqual(moodInputSignature(saved), saved.snapshot.inputSignature);
  assert.equal(moodTimeline(saved).find(part => part.category).category, "安心");
  assert.equal(saved.snapshot.timeline.find(part => part.category).category, "平静");
});

test("the timed arrangement gives score and lyric models the same named regions", () => {
  const work = newMoodWork("acoustic_piano");
  const mood = work.mood;
  mood.durationSeconds = 60;
  mood.curve = [{ x: 0, y: .1 }, { x: .35, y: .1 }, { x: .65, y: .9 }, { x: 1, y: .9 }];
  mood.bands = [{ categoryId: "sad", low: 0, high: .25 }, { categoryId: "happy", low: .75, high: 1 }];
  const plan = planMoodScore(mood, "雨后回家");
  const prompt = JSON.parse(moodPrompt(mood, "", "钢琴", false, plan).split("\n").at(-1));
  assert.ok(prompt.sections[0].moods.some(part => part.emotion === "伤心"));
  assert.ok(prompt.sections.at(-1).moods.some(part => part.emotion === "开心"));
  const reply = { key: "C 大调", interpretation: "从低处逐渐展开", sections: plan.sections.map((section, index) => ({
    id: section.id, notes: [[0, index < 2 ? 58 : 72, 1, .6], [2, 62, 1, .6]],
  })) };
  const score = parseMoodScore(JSON.stringify(reply), mood, work.tracks[0].id, plan);
  assert.equal(seconds(score), 60);
  assert.equal(score.notes[0].pitch, 58);
  assert.equal(score.notes.find(note => note.beat === score.sections.at(-1).start).pitch, 72);
  const slots = planLyrics(score.notes, score.sections, { timeline: plan.timeline, beats: score.bars * 4 });
  const words = JSON.parse(songLyricPrompt(slots, "", { key: score.key, bpm: score.bpm }).split("\n").at(-1));
  assert.ok(words.phrases.some(phrase => phrase.emotion === "伤心"));
  assert.ok(words.phrases.some(phrase => phrase.emotion === "开心"));
  assert.ok(words.phrases.some(phrase => phrase.moods.some(part => !part.category)));
  const local = composeMoodScore(mood, work.tracks[0].id, "", plan);
  assert.ok(local.notes[0].velocity < local.notes.at(-1).velocity);
  reply.sections.pop();
  assert.throws(() => parseMoodScore(JSON.stringify(reply), mood, work.tracks[0].id, plan), /段落/);
});

test("mood scores fit the requested duration and reject malformed phrases", () => {
  const work = newMoodWork("acoustic_piano");
  const track = work.tracks[0].id;
  const arrangement = {
    sections: ["intro", "verse", "chorus", "bridge", "outro"].map((role, index) => ({
      role,
      notes: [[0, 60 + index, 1, 0.5], [2.5, 60 + index, 1, 0.6], [8.5, 60 + index, 1, 0.5], [12.5, 60 + index, 1, 0.5]],
    })),
    bpm: 96,
    key: "C 大调",
    interpretation: "前段平稳，随后上扬并回落",
  };
  for (const duration of [1, 37, 180, 599, 600]) {
    work.mood.durationSeconds = duration;
    const score = parseMoodScore("乐句\n```json\n" + JSON.stringify(arrangement) + "\n```", work.mood, track);
    assert.ok(Math.abs(seconds(score) - duration) < 1e-9);
    assert.ok(score.bpm >= 30 && score.bpm <= 260);
    assert.ok(score.notes.length > 0);
    assert.ok(score.notes.every(note => note.track === track && note.beat + note.length <= score.bars * 4));
    if (duration === 180) {
      assert.equal(score.bars, 72);
      const choruses = score.sections.filter(section => section.role === "chorus");
      assert.equal(choruses.length, 3);
      for (const { start } of choruses) {
        const phrase = score.notes.filter(note => note.beat >= start && note.beat < start + 8);
        assert.equal(phrase[0].pitch, 62);
        assert.ok(phrase.some(note => note.beat === start + 2.5 && note.pitch === 62));
        assert.ok(phrase.length >= 6);
      }
      const verse = score.sections.find(section => section.role === "verse");
      assert.ok(score.notes.filter(note => note.beat >= verse.start && note.beat < verse.start + 8).length >= 5);
      assert.ok(score.notes.every((note, index) =>
        index === 0 || score.notes[index - 1].beat + score.notes[index - 1].length <= note.beat));
    }
  }
  work.mood.durationSeconds = 180;
  const latePhrase = arrangement.sections.find(section => section.role === "verse");
  latePhrase.notes = [[0, 61, 1, 0.5], [3, 66, 1, 0.5],
    [14, 61, 0.5, 0.5], [14.5, 61, 0.5, 0.6], [15, 61, 1, 0.6]];
  const lateScore = parseMoodScore(JSON.stringify(arrangement), work.mood, track);
  const { start } = lateScore.sections.find(section => section.role === "verse");
  const attacks = lateScore.notes.filter(note => note.beat >= start + 8 && note.beat < start + 16);
  assert.deepEqual(attacks.map(note => note.beat - start), [13, 13.5, 14, 14.5, 15]);
  assert.equal(attacks.at(-1).length, 1);
  assert.ok(lateScore.notes.some(note => note.beat > start && note.beat < start + 3 && note.pitch === 62));
  const chorus = arrangement.sections[2].notes;
  arrangement.sections[2].notes = arrangement.sections[1].notes;
  assert.throws(() => parseMoodScore(JSON.stringify(arrangement), work.mood, track), /缺少不同的开头/);
  arrangement.sections[2].notes = chorus;
  arrangement.sections[2].notes[0][1] = 97;
  assert.throws(() => parseMoodScore(JSON.stringify(arrangement), work.mood, track), /音域/);
  assert.equal(work.notes.length, 0);
});

test("pop arrangements have a distinct chorus and every note has a real hand-play key", () => {
  const work = newMoodWork("acoustic_piano");
  work.mood.curve = [{ x: 0, y: 0.2 }, { x: 0.6, y: 0.9 }, { x: 1, y: 0.3 }];
  const playable = new Set(keyboard.filter(key => key.keyCode).map(key => pitchOf(key.name)));
  const firstBar = (score, section) => score.notes.filter(n => n.beat >= section.start && n.beat < section.start + 4)
    .map(n => [n.beat - section.start, n.pitch]);
  for (const request of ["深夜独处，低声唱", "清快明亮，110 BPM"]) {
    const score = composeMoodScore(work.mood, work.tracks[0].id, request);
    const choruses = score.sections.filter(section => section.role === "chorus");
    const verse = score.sections.find(section => section.role === "verse");
    assert.equal(choruses.length, 3);
    assert.notDeepEqual(firstBar(score, verse), firstBar(score, choruses[0]));
    assert.deepEqual(choruses.map(section => firstBar(score, section)), Array(3).fill(firstBar(score, choruses[0])));
    assert.ok(score.notes.every((note, index) => playable.has(note.pitch) &&
      (!index || score.notes[index - 1].beat + score.notes[index - 1].length <= note.beat)));
    assert.equal(seconds(score), 180);
  }
  const short = composeMoodScore({ ...work.mood, durationSeconds: 1 }, work.tracks[0].id, "平静");
  assert.deepEqual(short.sections.map(section => section.role), ["chorus"]);
  assert.ok(short.notes.length && short.notes.every(note => note.beat + note.length <= short.bars * 4));
});

test("model and local lyrics reuse the hook, then answer it in the final chorus", () => {
  const work = newMoodWork("acoustic_piano");
  const score = composeMoodScore(work.mood, work.tracks[0].id, "深夜");
  const slots = planLyrics(score.notes, score.sections);
  const context = { bpm: score.bpm, key: score.key, scene: "深夜独处" };
  const request = JSON.parse(songLyricPrompt(slots, "写歌词", context).split("\n").at(-1));
  assert.equal(request.phrases.filter(phrase => phrase.role === "chorus").length, 5);
  assert.equal(request.form.filter(section => section.role === "chorus").length, 3);
  assert.ok(request.form.filter(section => section.role === "chorus").every(section => section.slots.length === 4));
  assert.ok(request.phrases.filter(phrase => phrase.role === "chorus").every(phrase => phrase.endingBeat <= 8));
  assert.deepEqual(request.form.flatMap(section => section.slots), slots.map(slot => slot.id));
  assert.throws(() => parseSongLyrics('{"lines":[]}', slots), /缺少/);
  const local = localSongLyrics(slots, "写歌词", context);
  const model = JSON.stringify({ lines: request.phrases.map(phrase => ({
    slot: phrase.slot, text: local.get(phrase.slot),
  })) });
  const repetitive = JSON.stringify({ lines: request.phrases.map(phrase => ({
    slot: phrase.slot, text: phrase.role === "verse" ? "等" : local.get(phrase.slot),
  })) });
  assert.throws(() => parseSongLyrics(repetitive, slots), /重复过多/);
  assert.throws(() => parseSongLyrics(JSON.stringify({ lines: request.phrases.map(() => "……") }), slots), /只有标点/);
  assert.throws(() => parseSongLyrics(JSON.stringify({ lines: request.phrases.map(() => "OK") }), slots), /普通话/);
  const review = JSON.parse(songLyricPrompt(slots, "写歌词", context, {
    draft: parseSongLyrics(model, slots),
  }).split("\n").at(-1));
  assert.deepEqual(review.draft, Object.fromEntries(local));
  assert.deepEqual(review.form, request.form);
  const byId = new Map(score.notes.map(note => [note.id, note]));
  for (const text of [parseSongLyrics(model, slots), local]) {
    const lyrics = fitSongLyrics(slots, text);
    assert.deepEqual(lyrics.words.map(word => word.text).join(""), lyrics.lines.join("\n"));
    const sung = slots.filter(slot => text.get(slot.id));
    assert.deepEqual(lyrics.words.flatMap(word => word.notes), sung.flatMap(slot => slot.notes.map(note => note.id)));
    for (const slot of slots.filter(slot => slot.role === "chorus")) {
      const id = slot.notes[0].id;
      const start = lyrics.words.findIndex(word => word.notes.includes(id));
      assert.equal(lyrics.words[start].notes[0], id);
      assert.ok(lyrics.words.slice(start).some(word => word.notes.some(note => byId.get(note).beat === slot.notes.at(-1).beat)));
    }
    assert.equal(new Set(sung.flatMap((slot, index) => slot.id === "chorus-1" ? [lyrics.lines[index]] : [])).size, 1);
    assert.ok(lyrics.lines.every(line => line.length >= 2));
  }
  const chapter = (role, section) => slots.filter(slot => slot.role === role && slot.section === section)
    .map(slot => local.get(slot.id));
  assert.ok(chapter("verse", 1).includes("我照旧在桌上摆了两杯"));
  assert.ok(chapter("verse", 2).includes("轮到我等你才明白"));
  assert.ok(chapter("bridge", 1).includes("你累了吗"));
  assert.ok(chapter("outro", 1).includes("这次我下楼去接你"));
  const completeVocal = singingSegments({ ...score, words: fitSongLyrics(slots, local).words });
  assert.ok(completeVocal.length > 10);
  assert.ok(completeVocal.at(-1).time[1] > 160_000 && completeVocal.at(-1).time[1] <= 180_000);
  assert.ok(completeVocal.every((part, i) => !i || completeVocal[i - 1].time[1] <= part.time[0]));
  assert.deepEqual(suppliedLyricLines("歌词原文：一行春风\n一盏灯"), ["一行春风", "一盏灯"]);
  assert.deepEqual(suppliedLyricLines("请写一首关于父亲的歌\n用旧车票串起两代人的视角"), []);
});

test("local lyrics keep the turning point in short arrangements and let extended sections breathe", () => {
  const work = newMoodWork("acoustic_piano");
  const intent = "远行后第一次回家";
  const context = { bpm: 80, key: "A 小调", scene: "深夜独处" };
  const short = composeMoodScore({ ...work.mood, durationSeconds: 30 }, work.tracks[0].id, intent);
  const shortSlots = planLyrics(short.notes, short.sections);
  const shortLyrics = fitSongLyrics(shortSlots, localSongLyrics(shortSlots, intent, context));
  assert.ok(shortLyrics.lines.includes("你把车票折成一扇门"));
  assert.ok(shortLyrics.lines.includes("旧票背面写着新门牌"));
  assert.equal(shortLyrics.lines.at(-1), "把票收好");
  const sparse = shortSlots.map(slot => ({ ...slot, notes: slot.notes.slice(0, 3) }));
  const sparseLyrics = fitSongLyrics(sparse, localSongLyrics(sparse, intent, context));
  assert.ok(sparseLyrics.lines.includes("你折票"));
  assert.ok(sparseLyrics.lines.includes("新门牌"));
  assert.equal(sparseLyrics.lines.at(-1), "收好票");

  const long = composeMoodScore({ ...work.mood, durationSeconds: 600 }, work.tracks[0].id, intent);
  const longSlots = planLyrics(long.notes, long.sections);
  const longLyrics = fitSongLyrics(longSlots, localSongLyrics(longSlots, intent, context));
  assert.equal(longLyrics.lines.filter(line => line === "你把车票折成一扇门").length, 1);
  assert.equal(longLyrics.lines.filter(line => line === "家里还有没有姜").length, 1);
  assert.equal(longLyrics.words.map(word => word.text).join(""), longLyrics.lines.join("\n"));
});

test("Mandarin singing metadata keeps the score clock, rest and sung syllables", () => {
  const notes = [
    { id: "a", beat: 1, length: 0.5, pitch: 64 },
    { id: "b", beat: 1.5, length: 0.5, pitch: 65 },
    { id: "c", beat: 2, length: 1, pitch: 67 },
    { id: "d", beat: 3.5, length: 0.5, pitch: 64 },
  ];
  const score = { bpm: 120, bars: 1, notes, words: [
    { text: "重", notes: ["a"] },
    { text: "庆，", notes: ["b", "c"] },
    { text: "灯", notes: ["d"] },
  ] };
  const [segment] = singingSegments(score);
  assert.deepEqual(segment.time, [380, 2000]);
  assert.equal(segment.phoneme, "<SP> zh_chong2 zh_qing4 zh_qing4 <SP> zh_deng1");
  assert.equal(segment.note_pitch, "0 64 65 67 0 64");
  assert.equal(segment.note_type, "1 2 2 3 1 2");
  assert.equal(segment.duration, "0.120 0.260 0.240 0.500 0.260 0.240");
  assert.throws(() => singingSegments({ ...score, words: [] }), /请先为曲谱配词/);
  const [twoCharacters] = singingSegments({ ...score, words: [{ text: "清晨", notes: ["a"] }] });
  assert.equal(twoCharacters.phoneme, "<SP> zh_qing1 zh_chen2 <SP>");
  assert.equal(twoCharacters.note_pitch, "0 64 64 0");
  const [neutral] = singingSegments({ ...score, words: [{ text: "喝了绿茶", notes: ["a", "b", "c", "d"] }] });
  assert.ok(neutral.phoneme.includes("zh_le5"));
  assert.ok(neutral.phoneme.includes("zh_lu:4"));
});

test("a faster arrangement keeps the requested duration and moves note and voice clocks together", () => {
  const work = newMoodWork("acoustic_piano");
  const normal = planMoodScore(work.mood, "96 BPM");
  work.mood.tempoMultiplier = 1.5;
  const faster = planMoodScore(work.mood, "96 BPM");
  assert.equal(faster.bpm, normal.bpm * 1.5);
  const score = composeMoodScore(work.mood, work.tracks[0].id, "96 BPM", faster);
  assert.equal(seconds(score), work.mood.durationSeconds);
  const notes = [{ id: "first", beat: 0, length: 1, pitch: 60 }, { id: "second", beat: 1, length: 1, pitch: 67 }];
  const words = [{ text: "晴\n", notes: ["first"] }, { text: "空", notes: ["second"] }];
  const [segment, extra] = singingSegments({ ...score, notes, words });
  assert.equal(extra, undefined);
  assert.equal(segment.note_pitch, "60 67 0");
  assert.equal(segment.duration, "0.420 0.420 0.120");
});

test("pop generation fixes its BPM before the model request and uses denser offbeat phrasing", () => {
  const { mood, tracks } = newMoodWork("acoustic_piano");
  const pop = planMoodScore(mood, "");
  const slow = planMoodScore(mood, "88 BPM");
  assert.equal(pop.bpm, 116);
  assert.equal(slow.bpm, 88);
  assert.equal(pop.groove, "pop");
  assert.equal(slow.groove, "soft");
  const popScore = composeMoodScore(mood, tracks[0].id, "", pop);
  const slowScore = composeMoodScore(mood, tracks[0].id, "88 BPM", slow);
  const chorus = score => {
    const { start } = score.sections.find(section => section.role === "chorus");
    return score.notes.filter(note => note.beat >= start && note.beat < start + 8);
  };
  assert.ok(chorus(popScore).length > chorus(slowScore).length);
  assert.ok(chorus(popScore).some(note => note.beat % 4 === 1.5));
  mood.tempoMultiplier = 1.5;
  assert.equal(previewMoodBpm(mood, ""), 174.66666666666666);
  const faster = planMoodScore(mood, "");
  const sent = JSON.parse(moodPrompt(mood, "", "钢琴", false, faster).split("\n").at(-1));
  assert.equal(sent.bpm, previewMoodBpm(mood, ""));
  assert.equal(sent.groove, "pop");
});

test("reordering mood bands moves their labels through fixed vertical slots", () => {
  const bands = [
    { categoryId: "sad", low: .1, high: .3 }, { categoryId: "calm", low: .4, high: .6 },
    { categoryId: "happy", low: .7, high: .9 },
  ];
  const result = reorderMoodBands(bands, "sad", "happy");
  assert.deepEqual(result.map(band => band.categoryId), ["sad", "happy", "calm"]);
  assert.deepEqual(result.map(band => band.low), [.7, .4, .1]);
  assert.equal(bands[0].low, .1);
  assert.equal(reorderMoodBands(bands, "sad", "sad"), undefined);
});

test("singing connects short in-line releases while keeping lyric pauses and exact onsets", () => {
  const notes = [{ id: "a", beat: 1, length: .7, pitch: 62 }, { id: "b", beat: 2, length: .7, pitch: 67 },
    { id: "c", beat: 3, length: 1, pitch: 64 }];
  const [segment] = singingSegments({ bpm: 120, bars: 1, notes, words: [
    { text: "清", notes: ["a"] }, { text: "风\n", notes: ["b"] }, { text: "来", notes: ["c"] },
  ] });
  assert.equal(segment.note_pitch, "0 62 67 0 64");
  assert.equal(segment.duration, "0.120 0.500 0.360 0.140 0.500");
});

test("lyric-first composition preserves line order and binds each unit to a sung onset", () => {
  const work = newMoodWork("acoustic_piano");
  work.mood.durationSeconds = 36;
  const text = "我推开窗\n听见小雨\n\n雨落在掌心";
  const polish = JSON.parse(polishLyricPrompt(text, "强调转场", "雨后").split("\n").at(-1));
  assert.ok(polish.craft.some(rule => rule.includes("转场")));
  assert.equal(parsePolishedLyrics(JSON.stringify({ lines: text.split("\n") })), text);
  const plan = planLyricScore(work.mood, text, "");
  const local = composeLyricScore(plan, work.tracks[0].id);
  const prompt = JSON.parse(lyricScorePrompt(plan, "", "").split("\n").at(-1));
  const reply = { key: "C 大调", interpretation: "围绕雨水的动作", phrases: prompt.phrases.map(phrase => ({
    id: phrase.id, notes: Array.from({ length: phrase.units }, (_, unit) => [unit * .5, 60 + unit, .5, .7]),
  })) };
  const model = parseLyricScore(JSON.stringify(reply), plan, work.tracks[0].id);
  for (const score of [local, model]) {
    assert.equal(seconds(score), 36);
    assert.equal(score.words.map(word => word.text).join(""), text.replace("\n\n", "\n"));
    assert.equal(score.words.length, 13);
    assert.ok(singingSegments(score).length);
  }
  reply.phrases[0].notes.pop();
  assert.throws(() => parseLyricScore(JSON.stringify(reply), plan, work.tracks[0].id), /不一致/);
});

test("a returning lyric refrain keeps its role, pitch and rhythm after verse two", () => {
  const work = newMoodWork("acoustic_piano");
  work.mood.durationSeconds = 32;
  const plan = planLyricScore(work.mood, "锅里还温着汤\n\n等你推开那扇窗\n\n楼上有脚步响\n\n等你推开那扇窗", "120 BPM");
  const score = composeLyricScore(plan, "vocal");
  assert.deepEqual(score.sections.map(s => s.role), ["verse", "chorus", "verse", "chorus"]);
  const pattern = s => score.notes.filter(n => n.beat >= s.start && n.beat < s.end)
    .map(n => [n.beat - s.start, n.pitch, n.length]);
  assert.deepEqual(pattern(score.sections[1]), pattern(score.sections[3]));
});

test("pop repetition recalls the hook across choruses without looping it inside each chorus", () => {
  const profile=profileFor({style:"pop",pop:{strength:100,seed:3}});
  const notes=Array.from({length:32},(_,beat)=>({beat,length:.5,pitch:64,velocity:.7}));
  applyPop(notes,[{role:"chorus",start:0,end:16},{role:"chorus",start:16,end:32}],"C 大调",{...profile,repeat:true});
  const shape=i=>notes.slice(i,i+6).map(n=>n.pitch);
  assert.deepEqual(shape(0),shape(16));
  assert.notDeepEqual(shape(0),shape(8));
});

test("a one-line teaser still lets a 37-line lyric return to its chorus", () => {
  const work = newMoodWork("acoustic_piano");
  work.mood.durationSeconds = 181;
  const lines = Array(32).fill("雨声又落下").join("\n");
  const text="听见就拍两下\n\n"+lines+"\n\n听见就拍两下\n那一扇窗\n\n听见就拍两下\n我为你鼓掌";
  const plan=planLyricScore(work.mood,text,"106 BPM");
  assert.deepEqual(plan.sections.map(s=>s.role),["intro","verse","chorus","chorus"]);
  assert.equal(plan.phrases.length,37);
});

test("pop hooks survive a rewritten final line and lift above the verse", () => {
  const work = newMoodWork("acoustic_piano");
  work.mood.durationSeconds = 48;
  const plan = planLyricScore(work.mood, "窗边的我\n\n听见就拍两下\n你先唱吧\n\n窗边的你\n\n听见就拍两下\n我来鼓掌", "120 BPM");
  const score = composeLyricScore({...plan, groove:"pop"}, "vocal");
  assert.deepEqual(score.sections.map(s => s.role), ["verse", "chorus", "verse", "chorus"]);
  const pitches = i => score.notes.filter(n=>n.beat>=plan.phrases[i].start && n.beat<plan.phrases[i].start+8).map(n=>n.pitch);
  assert.deepEqual(pitches(1),pitches(4));
  assert.ok(Math.max(...pitches(1)) > Math.max(...pitches(0)));
});

test("Qixuan keeps adjacent verse and refrain separate without changing SoulX input", () => {
  const notes=[0,1,2,3].map(beat=>({id:String(beat),track:"v",beat,pitch:62+beat,length:1}));
  const song={bpm:120,bars:1,notes,words:[{notes:["0","1"],text:"开窗\n"},{notes:["2","3"],text:"听见"}],
    sections:[{start:0,end:2,role:"verse"},{start:2,end:4,role:"chorus"}]};
  const lines=singingForVoice(song,{voice:"qixuan",register:"auto"});
  assert.deepEqual(lines.map(s=>s.section),["verse","chorus"]);
  assert.deepEqual(singingForVoice(song,{voice:"female",register:"auto"}),singingSegments(song));
});

test("each score in the hand-play catalog has a lyric display source", () => {
  const catalog = [...manualCatalog, ...xmlCatalog, ...midiCatalog, ...numberedCatalog];
  const existing = new Set(manualCatalog.filter(item => item.lyrics?.trim()).map(item => item.name.trim()));
  for (const { name } of catalog) {
    const title = name.trim();
    assert.ok(existing.has(title) || publicDomainLyrics.has(title) || practiceLyric(title)?.text, title);
  }
});
import { calibratedScore } from "../../apps/desktop/src/calibrated-scores.ts";
import { chorusExcerpt } from "../../apps/desktop/src/chorus-excerpt.ts";
import { vocalMusicXml } from "../../apps/desktop/src/vocal-xml.ts";
import { editScoreLyrics, workUnitCues } from "./lyric-timing.ts";
import { exportMidi, parseLyrics } from "../../apps/desktop/src/score-files.ts";
import { createRequire } from "node:module";
const {parseMidi} = createRequire(new URL("../../apps/desktop/package.json",import.meta.url))("midi-file");
test("new melody presets differ at the same tempo and retain ordered positive durations",()=>{
  const work=newMoodWork("acoustic_piano"), samples=[];
  for(const style of ["ballad","pop","dance"]){
    for(const gridMode of ["practice","production"]){
      Object.assign(work.mood,{style,gridMode,durationSeconds:60});
      const p=planMoodScore(work.mood,"112 BPM"),s=composeMoodScore(work.mood,"t","112 BPM",p);
      assert.equal(s.bpm,112);
      const lp=planLyricScore(work.mood,"音量再大一点\n刚好听见你\n\n下一拍给我","112 BPM");
      const ls=composeLyricScore(lp,"t");
      for(const score of [s,ls]) assert.ok(score.notes.every((n,i,ns)=>n.length>0&&n.beat%p.grid===0&&(!i||ns[i-1].beat+ns[i-1].length<=n.beat+1e-8)),style+"/"+gridMode);
      if(gridMode==="production") samples.push(s.notes.map(n=>n.beat).join(","));
      if(style==="dance" && gridMode==="production") assert.ok(s.notes.some(n=>n.beat%0.5!==0));
    }
  }
  assert.equal(new Set(samples).size,3);
});
test("edits, changing tempo, MIDI, MusicXML and the short audition share the lyric anchors",()=>{
  const w=newMoodWork("acoustic_piano");w.bpm=120;w.bars=4;
  w.sections=[{role:"intro",start:0,end:4},{role:"chorus",start:4,end:16}];
  w.notes=[0,4,5,8,9,12].map((beat,i)=>({beat,id:"n"+i,track:w.tracks[0].id,pitch:60+i,length:1,velocity:.8}));
  w.words=[{text:"你",notes:["n1","n2"]},{text:"来\n",notes:["n3"]},{text:"这",notes:["n4"]},{text:"里",notes:["n5"]}];
  w.vocal={id:"old",durationMs:8000,voiceName:"old"};
  const changed=editScoreLyrics(w,"你来\n那边",[]);
  assert.deepEqual(changed.words.slice(0,2),w.words.slice(0,2));
  assert.deepEqual(changed.words.slice(-2).map(x=>x.text),["那","边"]);
  assert.equal(changed.vocal,undefined);assert.equal(changed.scoreLyrics,undefined);
  for(const bpm of [90,120]){
    changed.bpm=bpm;const cues=workUnitCues(changed),seg=singingSegments(changed);
    assert.equal(cues[0].at,4*60/bpm);
    let starts=[];for(const s of seg){let at=s.time[0];s.note_type.split(" ").forEach((type,i)=>{if(type==="2")starts.push(at);at+=Number(s.duration.split(" ")[i])*1000;});}
    assert.ok(starts.every((at,i)=>Math.abs(at-cues[i].at*1000)<=10.1));
    const midi=parseMidi(exportMidi(changed,cues));let tick=0;const ticks=[];
    for(const e of midi.tracks[0]){tick+=e.deltaTime;if(e.type==="lyrics")ticks.push(tick);}
    assert.deepEqual(ticks,[4,8,9,12].map(b=>b*480));
    const xml=vocalMusicXml(changed);assert.ok(xml.includes("<extend/>") && !xml.includes("<text>里</text>") && xml.includes("<text>边</text>"));
    assert.equal((xml.match(/<measure number=/g)||[]).length,4);
    const clip=chorusExcerpt(changed);assert.equal(clip.notes[0].beat,0);assert.equal(clip.bars,2);
    assert.ok(clip.words.every(w=>w.notes.every(id=>clip.notes.some(n=>n.id===id))));
  }
});
test("timed practice arrangements follow sung units and plain text never fabricates sync",()=>{
  assert.deepEqual(parseLyrics("头一句\n下一句",[{at:0,gap:0,notes:[{beat:0,length:1}]}]),[]);
  assert.deepEqual(parseLyrics("[00:03.250]进来",[]),[{at:3.25,text:"进来"}]);
  for(const [title,count] of [["祝你生日快乐",25],["小星星",42]]){
    const s=calibratedScore(title);assert.equal(s.units.length,count);assert.equal(s.notes.length,count);
    assert.deepEqual(s.notes.map(n=>n.beat),s.units.map(u=>u.at));
    assert.ok(s.notes.some(n=>n.length!==s.notes[0].length));
  }
});
test("explicit tempo survives a partial final measure in both composition paths",()=>{
  const w=newMoodWork("acoustic_piano"); w.mood.durationSeconds=17;
  const p=planMoodScore(w.mood,"来一首117 BPM的舞曲");
  const score=composeMoodScore(w.mood,"v","来一首117 BPM的舞曲",p);
  const lyric=composeLyricScore(planLyricScore(w.mood,"耳机给我\n一边就好","117 bpm"),"v");
  for(const s of [score,lyric]){
    assert.equal(s.bpm,117);assert.equal(seconds(s),17);
    assert.ok(s.notes.every(n=>n.beat+n.length<=s.bars*4+1e-8));
  }
});
test("legacy practice edits preserve the edited text and retire obsolete vocal takes",async()=>{
  const {migrateLyricLayers}=await import("./lyric-timing.ts");
  const w=newWork(),notes=[0,1].map((beat,i)=>({beat,id:String(i),pitch:60,length:1,velocity:.6,track:w.tracks[0].id}));
  Object.assign(w,{notes,words:[{text:"原",notes:["0"]},{text:"词",notes:["1"]}],scoreLyrics:[{at:0,text:"新词"}],vocal:{id:"old"}});
  const edited=migrateLyricLayers(w);assert.equal(edited.words.map(w=>w.text).join(""),"新词");assert.equal(edited.vocal,undefined);
  w.scoreLyrics=[{at:20,text:"留住文字"}];const pending=migrateLyricLayers(w);
  assert.equal(pending.lyricText,"留住文字");assert.deepEqual(pending.previousLyricWords,w.words);
});

test("generated Mandarin line sustains through instrumental releases without moving a syllable", () => {
  const notes = [[0,64,.5],[1.5,67,.275],[3,72,.55],[5,69,.275],[6.5,71,.275]].map(([beat,pitch,length],i)=>({id:String(i),track:"lead",beat,pitch,length}));
  const words = [..."我还在等你"].map((text,i)=>({text,notes:[String(i)]}));
  const work = {bpm:116,bars:2,mood:{snapshot:{}},notes,words};
  const segments = singingSegments(work);
  assert.equal(segments.length,1);
  assert.equal(segments[0].text,"我 还 在 等 你 <SP>");
  const starts = [segments[0].time[0]];
  for (const d of segments[0].duration.split(" ")) starts.push(starts.at(-1)+Math.round(Number(d)*1000));
  assert.deepEqual(starts.slice(0,5),notes.map(n=>Math.round(n.beat*60000/116/20)*20));
  assert.equal(starts.at(-1),segments[0].time[1]);
  assert.deepEqual(notes.map(n=>n.length),[.5,.275,.55,.275,.275]);
  // Keep an instrumental answer, punctuation and unmarked long breaks intact.
  for (const version of [
    {...work,notes:[...notes,{id:"fill",track:"lead",beat:.75,pitch:55,length:.5}]},
    {...work,words:[{...words[0],text:"我，"},...words.slice(1)]},
    {...work,words:[{...words[0],text:"我\n"},...words.slice(1)]},
    {...work,notes:notes.map((n,i)=>i?{...n,beat:n.beat+2}:n),bars:3},
    {...work,mood:undefined},
  ]) assert.match(singingSegments(version)[0].text,/^我 <SP>/);
});

test("sung written duration and same-pitch melisma survive instrumental articulation", () => {
  const notes = [0,1,2].map((beat,i)=>({id:String(i),track:"lead",beat,pitch:64,length:.5,instrumentGate:.5}));
  const s = singingSegments({bpm:120,bars:1,notes,words:[{text:"来",notes:["0","1"]},{text:"来",notes:["2"]}]})[0];
  assert.equal(s.text,"来 来 <SP>");
  assert.equal(s.duration,"1.000 0.500 0.120");
  const changed=singingSegments({bpm:120,bars:1,notes:notes.map((n,i)=>i==1?{...n,pitch:67}:n),words:[{text:"来",notes:["0","1","2"]}]})[0];
  assert.equal(changed.note_type,"2 3 3 1");
});

test("a backing onset on the same track never cuts an already written sustained syllable", () => {
  const score = {bpm:120,bars:1,notes:[
    {id:"held",track:"keys",beat:0,pitch:67,length:2},
    {id:"harmony",track:"keys",beat:1,pitch:55,length:1},
  ],words:[{text:"来",notes:["held"]}]};
  assert.equal(singingSegments(score)[0].duration,"1.000 0.120");
});

test("automatic male register moves the vocal score only and preserves rests and timing", () => {
  const notes = [60,62,64,67].map((pitch,i) =>
    ({id:String(i),track:"v",beat:i+1,pitch,length:.75,velocity:.8}));
  const score = {notes,bpm:120,bars:2,words:[..."你听我唱"].map((text,i)=>({text,notes:[String(i)]}))};
  const original = singingSegments(score);
  for (const voice of ["male","youth","husk"]) {
    const auto = singingForVoice(score, {voice,register:"auto"});
    assert.equal(automaticOctave(voice,score), -12);
    assert.deepEqual(auto, original.map(part=>({...part,
      note_pitch:part.note_pitch.split(" ").map(p=>p==="0"?0:Number(p)-12).join(" ")})));
    for (const register of ["original","lower","higher","custom"])
      assert.deepEqual(singingForVoice(score,{voice,register}), original);
    const low={...score,notes:notes.map(n=>({...n,pitch:n.pitch-12}))};
    assert.equal(automaticOctave(voice,low),0);
  }
  for (const voice of ["female","amber","honey","mist","qixuan","custom","preview"])
    assert.deepEqual(singingForVoice(score,{voice,register:"auto"}),original);
  assert.deepEqual(notes.map(n=>n.pitch),[60,62,64,67]);
});

test("preview keeps the song's octave across a low phrase and ignores instrumental notes", () => {
  const notes=[54,64,65,67,36].map((pitch,i)=>({id:String(i),track:"v",beat:2*i,pitch,length:i===4?8:1,velocity:.8}));
  const score={notes,bpm:120,bars:4,words:[..."谁在等我"].map((text,i)=>({text,notes:[String(i)]}))};
  const phrase={...score,words:score.words.slice(0,1)};
  const settings={voice:"male",register:"auto"};
  assert.equal(automaticOctave("male",phrase),0);
  assert.equal(automaticOctave("male",score),-12);
  assert.equal(singingForVoice(phrase,settings,score)[0].note_pitch.split(" ").find(p=>p!=="0"),"42");
  assert.equal(singingForVoice(score,settings)[0].note_pitch.split(" ").find(p=>p!=="0"),"42");
  const bass={...score,notes:[{...notes[0],pitch:43},...notes.slice(1)]};
  assert.equal(automaticOctave("male",bass),0);
});

test("普通话歌声按歌词上下文区分多音字，跨行不借用下句读音", () => {
  const phones = text => mandarinPhones(text).map(p => p.slice(3,-1));
  assert.deepEqual(phones("还你最后一把钥匙\n还我第一天的心情").filter((_, i) => i === 0 || i === 8), ["huan","huan"]);
  assert.deepEqual(phones("我还给你买了花").slice(1,3), ["hai","gei"]);
  assert.deepEqual(phones("把名字还给我").slice(-3), ["huan","gei","wo"]);
  assert.deepEqual(phones("粘着一张纸\n举着手机").slice(0,7), ["zhan","zhe","yi","zhang","zhi","ju","zhe"]);
  assert.deepEqual(phones("琴行\n交给水\n教我和面"), ["qin","hang","jiao","gei","shui","jiao","wo","huo","mian"]);
  assert.deepEqual(phones("睡个好觉\n谁也没落下").slice(3), ["jiao","shui","ye","mei","la","xia"]);
  assert.deepEqual(phones("这笔钱我还\n你一天也别等").slice(4,6), ["hai","ni"]);
});

test("slow vocal pairs split on the written breath before the engine time limit", () => {
  const units = [..."河边看晚霞等你回家吧"];
  const notes = units.map((_, i) => ({
    id:String(i), track:"singer", beat:Math.floor(i / 5) * 8 + i % 5 * 1.6,
    length:i % 5 === 4 ? 1.15 : 1.6, pitch:60 + i % 3,
  }));
  const words = units.map((text,i) => ({text:text+(i===4?"\n":""),notes:[String(i)]}));
  const score={bpm:76,bars:4,notes,words};
  const text = segment => segment.text.replaceAll("<SP>","").replaceAll(" ","");
  assert.deepEqual(singingSegments(score).map(text),["河边看晚霞","等你回家吧"]);
  assert.deepEqual(singingSegments({...score,bpm:96}).map(text),[units.join("")]);
});
