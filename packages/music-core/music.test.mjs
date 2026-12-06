import test from "node:test";
import assert from "node:assert/strict";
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
import { composeMoodScore, moodPrompt, newMoodWork, parseMoodScore, planMoodScore } from "./mood.ts";
import { curveHeight, moodBandPlacement, moodCubics, moodInputSignature, moodTimeline } from "./mood-curve.ts";
import { fitSongLyrics, localSongLyrics, parseSongLyrics, planLyrics, songLyricPrompt, suppliedLyricLines } from "./lyrics.ts";
import { singingSegments } from "./singing.ts";
import keyboard from "../../src/config/notes.js";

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

test("model and local lyrics follow score phrases and reuse the same words at each chorus", () => {
  const work = newMoodWork("acoustic_piano");
  const score = composeMoodScore(work.mood, work.tracks[0].id, "深夜");
  const slots = planLyrics(score.notes, score.sections);
  const context = { bpm: score.bpm, key: score.key, scene: "深夜独处" };
  const request = JSON.parse(songLyricPrompt(slots, "写歌词", context).split("\n").at(-1));
  assert.equal(request.phrases.filter(phrase => phrase.role === "chorus").length, 2);
  assert.equal(request.form.filter(section => section.role === "chorus").length, 3);
  assert.ok(request.form.filter(section => section.role === "chorus").every(section => section.slots.length <= 2));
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
  assert.ok(chapter("verse", 1).includes("我照旧摆两杯"));
  assert.ok(chapter("verse", 2).includes("也曾独自等我"));
  assert.ok(chapter("bridge", 1).includes("你累了吗"));
  assert.ok(chapter("outro", 1).includes("下楼赴约"));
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
  assert.ok(shortLyrics.lines.includes("你把车票折好"));
  assert.ok(shortLyrics.lines.includes("旧票写新门牌"));
  assert.equal(shortLyrics.lines.at(-1), "把票收好");
  const sparse = shortSlots.map(slot => ({ ...slot, notes: slot.notes.slice(0, 3) }));
  const sparseLyrics = fitSongLyrics(sparse, localSongLyrics(sparse, intent, context));
  assert.ok(sparseLyrics.lines.includes("你折票"));
  assert.ok(sparseLyrics.lines.includes("新门牌"));
  assert.equal(sparseLyrics.lines.at(-1), "收好票");

  const long = composeMoodScore({ ...work.mood, durationSeconds: 600 }, work.tracks[0].id, intent);
  const longSlots = planLyrics(long.notes, long.sections);
  const longLyrics = fitSongLyrics(longSlots, localSongLyrics(longSlots, intent, context));
  assert.equal(longLyrics.lines.filter(line => line === "你把车票折好").length, 1);
  assert.equal(longLyrics.lines.filter(line => line === "按新门铃").length, 1);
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
