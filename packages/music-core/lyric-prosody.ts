import { alignLyricLines, type Note, type Word, type Work } from "@momo/music-core";
import { pinyin } from "pinyin-pro";
import { getJyutpingList } from "to-jyutping";

type Syllable = { char: string; notes: Note[] };
type Breath = { start?: number; end?: number; warned?: boolean };

// Use the same note IDs as the singer. Multi-character anchors do not give
// enough information to infer a tone conflict for an individual character.
function inspectLine(units: Syllable[], bpm: number, cantonese: boolean, breath: Breath) {
  if (!units.length || !Number.isFinite(bpm) || bpm <= 0) return [];
  const issues = new Set<string>();
  const seconds = 60 / bpm;
  const text = units.map(u => u.char).join("");
  const sounds = cantonese ? getJyutpingList(text).map(([,s]) => s)
    : pinyin(text, { type: "array", toneType: "num", nonZh: "removed" });
  const tones = sounds.map(s => Number(s?.at(-1)));
  const peak = Math.max(...units.flatMap(unit => unit.notes.map(n => n.pitch)));
  let rapid = 0;
  for (const [i, { char, notes }] of units.entries()) {
    const start = notes[0], last = notes.at(-1)!;
    const duration = notes.reduce((total, note) => total + note.length, 0) * seconds;
    const next = units[i+1]?.notes[0];
    if (next && (next.beat - start.beat) * seconds < 0.16) rapid++;
    else rapid = 0;
    if (rapid === 4) issues.add("连续五字起音密集，试读咬字或减字");
    // A line break alone does not provide time to breathe.
    for (const note of notes) {
      if (breath.start === undefined || breath.end === undefined || note.beat < breath.start
          || (note.beat - breath.end) * seconds >= 0.24) {
        breath.start = note.beat;
        breath.warned = false;
      }
      breath.end = note.beat + note.length;
      if (!breath.warned && (breath.end - breath.start) * seconds > 9) {
        issues.add("连续演唱超过九秒，检查换气位置");
        breath.warned = true;
      }
    }
    if (char.length !== 1) continue;
    const high = notes.some(n => n.pitch === peak && peak >= 72);
    if (/^[的得地了着和与而嘅]$/.test(char) && (duration >= 0.65 || high && start.beat % 2 === 0))
      issues.add("「"+char+"」占用"+(duration >= 0.65 ? "长音" : "高音强拍")+"，可把重心让给实词");
    if (sounds.length !== units.length) continue;
    if (high && duration >= 0.55 && (cantonese ? /[ptk][1-6]$/ : /^(?:[bpmfdtnlgkhjqxrzcswy]|[zcs]h)?[iüu][1-5]?$/).test(sounds[i] ?? ""))
      issues.add("「"+char+"」在高音延长，检查"+(cantonese ? "入声收尾" : "窄韵母的咬字"));
    if (cantonese) {
      // Only compare clear high and low register contrasts, not all six tones as a numeric scale.
      const a = tones[i], b = tones[i+1];
      if (next && ((a === 1 && (b === 4 || b === 6) && next.pitch >= last.pitch+4)
        || (b === 1 && (a === 4 || a === 6) && next.pitch <= last.pitch-4)))
        issues.add("「"+char+units[i+1].char+"」粤语高低调与旋律反向，试唱核对");
    } else if (duration >= 0.45 && ((tones[i] === 2 && last.pitch <= start.pitch-4)
        || (tones[i] === 4 && last.pitch >= start.pitch+4))) {
      issues.add("「"+char+"」字调与拖腔走势相反，试唱核对");
    }
  }
  return [...issues].slice(0,3);
}

function anchored(word: Word, byId: Map<string,Note>): Syllable[] {
  const char = word.text.replace(/[^\p{Script=Han}]/gu, "");
  const notes = word.notes.map(id => byId.get(id)).filter((n): n is Note => !!n);
  return char && notes.length ? [{ char, notes }] : [];
}

export function draftProsody(slots: { id: string; notes: Note[] }[], draft: Map<string,string>, bpm: number, cantonese = false) {
  const issues = new Set<string>();
  const breath: Breath = {};
  for (const slot of slots) {
    const byId = new Map(slot.notes.map(n => [n.id, n]));
    const units = alignLyricLines([draft.get(slot.id) ?? ""], slot.notes).flatMap(w => anchored(w, byId));
    for (const issue of inspectLine(units, bpm, cantonese, breath)) issues.add(slot.id+" "+issue);
    if (issues.size >= 8) break;
  }
  return [...issues].slice(0,8);
}

export function workProsody(work: Work, cantonese = false) {
  const byId = new Map(work.notes.map(n => [n.id, n]));
  const report: { line: number; text: string; issues: string[] }[] = [];
  const breath: Breath = {};
  let line = 1, units: Syllable[] = [], text = "";
  for (const [i, word] of work.words.entries()) {
    units.push(...anchored(word, byId));
    text += word.text;
    if (word.text.includes("\n") || i === work.words.length-1) {
      const issues = inspectLine(units, work.bpm, cantonese, breath);
      if (issues.length) report.push({ line, text: text.trim(), issues });
      units = [];
      text = "";
      line++;
    }
  }
  return report;
}
