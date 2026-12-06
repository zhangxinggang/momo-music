import { clamp, type MoodDraft, type Note, type ScoreSection } from "@momo/music-core";
import { chart } from "#chart";
import { get as scale } from "@tonaljs/scale";
import { chroma } from "@tonaljs/note";

export type PopSettings = { strength: number; seed: number };
export const chartDate = chart.date;
export const coverage = chart.groups.all;
type Style = NonNullable<MoodDraft["style"]>;
type Field = keyof typeof coverage;
export function profileFor(draft: Pick<MoodDraft,"style" | "pop">, intent = "") {
  if (!draft.pop?.strength) return;
  const style: Style = draft.style ?? (/舞曲|跳舞|派对/.test(intent) ? "dance" : /舒缓|抒情|慢歌/.test(intent) ? "ballad" : "pop");
  const group = chart.groups[style];
  const median = (key: Field) => group[key].quartiles[1] ?? coverage[key].quartiles[1];
  const strength = clamp(draft.pop.strength, 0, 100);
  const measured = median("centroid");
  const harmony = measured ? (measured > 1600 ? "guitar" : "piano") : style === "dance" ? "guitar" : "piano";
  const phrase = median("phrase") < 6 && strength >= 70 ? 4 : 8;
  const units = clamp(Math.round(median("verse") ?? median("units") ?? 9), 7, 11);
  const refrain = clamp(Math.round(median("refrain") ?? units), 7, 11);
  const requested = /([A-G][#b♯♭]?)\s*(大调|小调|major|minor)/i.exec(intent);
  const requestedKey = requested ? requested[1][0].toUpperCase() + requested[1].slice(1) +
    (/小调|minor/i.test(requested[2]) ? " 小调" : " 大调") : undefined;
  return { requestedKey, date: chart.date, seed: draft.pop.seed, style, strength, phrase, units, refrain,
    bpm: median("bpm"), range: clamp(Math.round(median("span") ?? 12), 8, 18),
    repeat: !!median("repeat"), steps: median("stepRatio") ?? .65,
    attacks: clamp(Math.round(median("onsets") ?? units), 6, 12),
    harmony, measuredTimbre: !!measured };
}
export type PopProfile = NonNullable<ReturnType<typeof profileFor>>;
export function popPrompt(p?: PopProfile) {
  if (!p) return "";
  return "参考强度 " + p.strength + "%，每 " + p.phrase + " 拍安排呼吸，主歌约 " + p.units + " 字，副歌约 " + p.refrain +
    " 字，服从实际音节容量和用户原词。主歌以具体动作切入，副歌核心句独立成意，回归时重唱，可自然押韵。重字靠强拍，句末留换气。副歌音域约 " +
    p.range + " 半音，尽量级进。只写原创内容，避开现成曲目。用户明确要求优先。\n";
}
function fingerprint(text: string) {
  let h = 5381;
  for (const ch of text) h = (Math.imul(33,h) + ch.codePointAt(0)!) >>> 0;
  return h;
}
const knownLines = new Set<number>(chart.lines);
const knownNotes = new Set<number>(chart.melodies);
export function knownLyric(line: string) {
  const han = line.replace(/[^\p{Script=Han}]/gu,"");
  for (let i = 0; i + 8 <= han.length; i++)
    if (knownLines.has(fingerprint(han.slice(i,i+8)))) return true;
  return false;
}
function collision(notes: Note[], pitches: number[]) {
  if (!knownNotes.size) return false;
  const intervals = pitches.slice(1).map((p,i) => (p-pitches[i]) + "/" + Math.round((notes[i+1].beat-notes[i].beat)*4));
  for (let i=0; i+7<=intervals.length; i++)
    if (knownNotes.has(fingerprint(intervals.slice(i,i+7).join(",")))) return true;
  return false;
}

function pitchesIn(key: string) {
  const tonic = /^([A-G][#b♯♭]?)/i.exec(key)?.[1].replace("♯","#").replace("♭","b") ?? "C";
  const pcs = scale(tonic + (/小调|minor|^[A-G][#b]?m$/i.test(key) ? " minor" : " major")).notes.map(n => chroma(n));
  return Array.from({length:22},(_,i)=>55+i).filter(p=>pcs.includes(p%12));
}
const closest = (pitches: number[], n: number) => pitches.reduce((best,p)=>Math.abs(p-n)<Math.abs(best-n)?p:best);

export function applyRequestedKey(notes: Note[], key: string, profile?: PopProfile) {
  const target = profile?.requestedKey;
  if (!target || target === key) return key;
  const root = (k:string) => chroma(k.match(/^[A-G][#b♯♭]?/i)?.[0].replace("♯","#").replace("♭","b") ?? "C") ?? 0;
  const shift = ((root(target)-root(key)+18)%12)-6;
  const allowed = pitchesIn(target);
  if (!allowed.length) return key;
  for (const n of notes) {
    let pitch = n.pitch+shift;
    while (pitch<55) pitch+=12;
    while (pitch>76) pitch-=12;
    n.pitch=closest(allowed,pitch);
  }
  return target;
}

// Score three alternate contours on the original grid. Retain IDs so user lyrics stay attached.
export function applyPop(notes: Note[], sections: ScoreSection[], key: string, profile?: PopProfile) {
  if (!profile) return;
  const allowed = pitchesIn(key);
  if (!allowed.length) return;
  // Recall the opening motif at each chorus. Other lines need their own answers.
  let hook: number[] | undefined;
  for (const section of sections) {
    if (section.role !== "chorus" && section.role !== "verse") continue;
    const chorus = section.role === "chorus";
    for (let start=section.start; start<section.end; start+=8) {
      const end = Math.min(start+8,section.end);
      const phrase = notes.filter(n=>n.beat>=start && n.beat<end);
      if (phrase.length < 3) continue;
      const refrain = chorus && start === section.start;
      const seed = profile.seed + (chorus ? Math.round((start-section.start)/8) : Math.floor(start));
      const amount = profile.strength / 100;
      const patterns = [[0,2,3,2,0,1,0,-1],[0,0,1,3,2,1,2,0],[0,1,2,1,3,2,0,1]];
      const candidates = patterns.map((_,k) => {
        const pattern = patterns[(k+seed)%3];
        const base = allowed.indexOf(closest(allowed, refrain ? 69 : chorus ? 66 : 62));
        const pitches = phrase.map((note,j) => {
          const target = hook && refrain && profile.repeat && j < hook.length - (k === 1 ? 2 : 0)
            ? hook[j] : allowed[clamp(base+pattern[j%8]+(seed%3)-1,0,allowed.length-1)];
          return closest(allowed, note.pitch*(1-amount) + target*amount);
        });
        const distances = pitches.slice(1).map((p,j)=>Math.abs(p-pitches[j]));
        const span = Math.max(...pitches)-Math.min(...pitches);
        const steps = distances.filter(d=>d<=2).length/distances.length;
        const jumps = distances.filter(d=>d>5).length;
        const repeated = distances.filter(d=>d===0).length;
        const strong = phrase.filter((n,j)=>n.beat%2===0 && pitches[j]>=pitches[0]).length;
        const score = strong*.2 - Math.abs(steps-profile.steps)*3 - Math.max(0,span-profile.range)*2 -
          jumps - repeated*.26 - (span<3 ? 2 : 0) - (collision(phrase,pitches) ? 100 : 0);
        return {pitches,score};
      }).sort((a,b)=>b.score-a.score);
      const selected = candidates[0].pitches;
      if (collision(phrase, selected)) {
        for (let j=3;j<selected.length;j+=4) selected[j] = closest(allowed, selected[j] + (selected[j] < 70 ? 3 : -3));
      }
      if (refrain && !hook) hook = selected;
      phrase.forEach((n,j) => {
        n.pitch = selected[j];
        if (n.beat%2===0) n.velocity = Math.min(1,n.velocity*(1+.12*amount));
      });
      const last = phrase.at(-1)!;
      if (end-last.beat>=1 && last.length > end-last.beat-.25) last.length = end-last.beat-.25;
    }
  }
}
