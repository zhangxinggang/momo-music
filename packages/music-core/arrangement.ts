import { get as scale } from "@tonaljs/scale";
import { chroma } from "@tonaljs/note";
import { clamp, totalBeats, type Note, type Work } from "@momo/music-core";
import { workUnitCues } from "@momo/music-core/lyric-timing";
import { curveHeight, moodCubics, scoreDrawing } from "@momo/music-core/mood-curve";

export const parts = ["drums", "bass", "chords", "strings"] as const;
export type Part = typeof parts[number];
export const partNames = { drums: "架子鼓", bass: "贝斯", chords: "和弦", strings: "弦乐" };
export type Mix = { level: number; mute: boolean; solo: boolean; pan: number };
export type Band = {
  mode: "off" | "rhythm" | "band";
  harmony: "piano" | "guitar";
  sounds?: Partial<Record<"chords" | "strings", string>>;
  density: number;
  seed: number;
  locks: Record<number, number>;
  mix: Record<Part, Mix>;
};
export type BandNote = Pick<Note, "pitch" | "velocity" | "beat" | "length"> & { part: Part };
export type Arrangement = {
  version: 1; seed: number; source: string; chords: string[]; events: BandNote[];
};

export function newBand(mode: Band["mode"] = "band"): Band {
  const track = (level: number, pan = 0): Mix => ({ level, pan, mute: false, solo: false });
  return { mode, density: 60, seed: 1, harmony: "piano", locks: {},
    mix: { drums: track(76), bass: track(68), chords: track(49, -22), strings: track(33, 24) } };
}
export function activeParts(band: Band) {
  return parts.slice(0, band.mode === "band" ? 4 : band.mode === "rhythm" ? 2 : 0);
}
export function mixGain(band: Band, part: Part) {
  const current = band.mix[part];
  const enabled = activeParts(band);
  return !enabled.includes(part) || current.mute || (!current.solo && enabled.some(p => band.mix[p].solo))
    ? 0 : current.level / 100;
}

export function chordPalette(key: string) {
  const root = /^([A-G][#b♯♭]?)/i.exec(key.trim())?.[1].replace("♯", "#").replace("♭", "b") ?? "C";
  const names = scale(root + (/小调|minor|^[A-G][#b]?m$/i.test(key) ? " minor" : " major")).notes;
  const tones = (names.length === 7 ? names : scale("C major").notes);
  return tones.map((name, i) => {
    const pcs = [0, 2, 4].map(j => chroma(tones[(i + j) % 7])!);
    const minor = (pcs[1] - pcs[0] + 12) % 12 === 3;
    const dim = (pcs[2] - pcs[0] + 12) % 12 === 6;
    return { name: name + (dim ? "dim" : minor ? "m" : ""), pcs, dim };
  });
}
type Triad = ReturnType<typeof chordPalette>[number];
type Measure = { notes: Note[]; start: number; end: number; role: string; cadence: boolean };

// A Viterbi pass balances the fit of sustained melody notes against bass motion and cadences.
function harmonize(bars: Measure[], palette: Triad[], band: Band) {
  const previous: number[][] = [];
  let scores = palette.map(() => 0);
  bars.forEach(({ start, end, notes, cadence }, i) => {
    const locked = band.locks[i];
    previous[i] = [];
    scores = palette.map(({ pcs, dim }, degree) => {
      const fit = notes.reduce((sum, n) => {
        const duration = Math.min(end, n.beat + n.length) - Math.max(start, n.beat);
        const stress = n.beat % 2 === 0 ? 1.5 : 1;
        return sum + duration * stress * (pcs.includes(n.pitch % 12) ? 1 : -.34);
      }, 0);
      const resolve = i === bars.length - 1 && bars.length > 1 && bars[i].role === "outro";
      const local = fit + (resolve && !degree ? 12 : 0) + (cadence && degree === 0 ? 2 : 0) + (!i && !degree ? 1 : 0) - (dim ? 2 : 0)
        + (locked === degree ? 100 : 0);
      const transitions = scores.map((score, prev) => {
        const distance = Math.abs(palette[prev].pcs[0] - pcs[0]);
        const step = (degree - prev + 7) % 7;
        return score + (!i ? 0 : (step === 3 ? 1 : step === 0 ? -1.4 : step === 1 ? .6 : 0)
          - Math.min(distance, 12 - distance) * .055);
      });
      const best = Math.max(...transitions);
      previous[i][degree] = transitions.indexOf(best);
      return local + best;
    });
  });
  let degree = scores.indexOf(Math.max(...scores));
  const result: Triad[] = [];
  for (let i = bars.length - 1; i >= 0; i--) {
    result[i] = palette[degree];
    degree = previous[i][degree];
  }
  return result;
}

function measures(work: Work) {
  const bars: Measure[] = Array.from({ length: Math.ceil(work.bars) }, (_, i) => {
    const start = i * 4, end = Math.min(start + 4, totalBeats(work));
    const section = work.sections?.find(s => s.start <= start && s.end > start);
    return { start, end, notes: [], role: section?.role ?? "verse", cadence: end >= (section?.end ?? totalBeats(work)) };
  });
  for (const note of work.notes) {
    for (let i = Math.max(0, Math.floor(note.beat / 4)); i < bars.length && i * 4 < note.beat + note.length; i++)
      bars[i].notes.push(note);
  }
  return bars;
}

export function arrange(work: Work): Arrangement | undefined {
  const band = work.mood?.band;
  if (!work.mood || !band || band.mode === "off" || !work.notes.length) return;
  const bars = measures(work);
  const chords = harmonize(bars, chordPalette(work.key), band);
  const events: BandNote[] = [];
  const cues = (work.words.length ? workUnitCues(work) : work.scoreLyrics ?? []).map(c => ({
    beat: Math.round(c.at * work.bpm / 60 * 4) / 4, text: c.text,
  }));
  const style = work.mood?.style ?? work.mood?.snapshot?.pop?.style ?? "pop";
  const drawing = scoreDrawing(work.mood);
  const wave = drawing.drawMode === "waveform" ? drawing.waveform : undefined;
  const envelope = moodCubics(wave ?? []);
  const energy = (beat: number) => curveHeight(envelope, beat / totalBeats(work));
  const enabled = activeParts(band);
  let lastVoicing = [48, 52, 55];
  bars.forEach(({ start, end, role, cadence, notes }, i) => {
    const final = bars.length > 1 && i === bars.length - 1;
    const release = bars.length > 2 && totalBeats(work) - start <= 5;
    const chorus = role === "chorus";
    const quiet = role === "intro" || role === "outro";
    const level = energy((start + end) / 2);
    const density = clamp(band.density / 100 * (level === undefined ? 1 : .35 + 1.05 * level)
      + (chorus ? .14 : quiet ? -.40 : 0), 0, 1);
    const phase = (i + band.seed) % 4;
    const words = cues.filter(c => c.beat >= start && c.beat < end);
    const attacks = words.length ? words.filter(c => !/^[的了个着吗呢吧啊]$/u.test(c.text.trim())).map(c => c.beat)
      : notes.filter(n => n.length >= .5).map(n => n.beat);
    const add = (part: Part, beat: number, pitch: number, length: number, velocity: number) => {
      if (!enabled.includes(part) || start + beat >= end - .001) return;
      if (release && (beat > .1 || end-start < 1 || part === "drums" || part === "strings")) return;
      if (release) length = Math.max(.25, end-start-.8);
      if (release || final) velocity *= .74;
      const amplitude = energy(start + beat);
      if (amplitude !== undefined) velocity *= .28 + .84 * amplitude;
      events.push({ part, beat: start + beat, pitch, length: Math.min(end - start - beat, length),
        velocity: +clamp(velocity * (chorus ? 1.08 : quiet ? .76 : 1), .01, 1).toFixed(3) });
    };
    const drum = (at: number, pitch: number, level: number) => add("drums", at, pitch, pitch === 49 ? 1.5 : .38, level);
    const kicks = new Set(style === "dance" && density > .35 ? [0, 1, 2, 3] : density > .24 ? [0, 2] : [0]);
    const sync = attacks.map(b => Math.round((b - start) * 4) / 4)
      .filter(b => b > 0 && b <= 3.5 && b % 1 && [...kicks].every(k => Math.abs(k - b) >= .5));
    if (density > .48 && sync.length) kicks.add(sync[phase % sync.length]);
    const ordered = [...kicks].sort((a, b) => a - b);
    const { pcs } = chords[i];
    const root = 35 + (pcs[0] - 35 + 36) % 12;
    ordered.forEach((at, k) => {
      drum(at, 36, at % 1 ? .36 : .61);
      const pitch = at === 2 && phase % 2 ? root + 7 : root;
      add("bass", at, pitch, Math.min((ordered[k + 1] ?? 4) - at, style === "dance" ? .52 : 1.56) * .89, .56);
    });
    if (density > .2) for (const beat of [1, 3]) drum(beat, 38, .41);
    const hatStep = density > .52 && style !== "ballad" ? .5 : 1;
    if (!quiet) for (let beat = 0; beat < 4; beat += hatStep)
      drum(beat, beat === 3.5 && phase === 0 ? 46 : 42, beat % 1 ? .09 : .14);
    if (chorus && bars[i - 1]?.role !== role) drum(0, 49, .32);
    if (!final && !quiet && cadence && density > .42 && !words.some(w => w.beat >= start + 3.25)) {
      drum(3.5, 45, .42);
      drum(3.75, 43, .36);
    }

    const variants = pcs.map((_, j) => {
      const low = 45 + (pcs[j] - 45 + 48) % 12;
      return [0, 1, 2].map(k => low + (pcs[(j + k) % 3] - pcs[j] + 12) % 12);
    });
    const cost = (v: number[]) => v.reduce((s, p, j) => s + Math.abs(lastVoicing[j] - p), 0);
    const voicing = variants.sort((a, b) => cost(a) - cost(b))[0];
    lastVoicing = voicing;
    const sparse = density < .42 || words.length >= 5;
    const strikes = sparse ? [0, 2] : phase % 2 ? [0, 1.5, 3] : [0, 1.5, 2.5, 3.5];
    for (const [j, at] of strikes.entries()) {
      const len = (strikes[j + 1] ?? 4) - at;
      voicing.forEach((p, index) => {
        const delay = band.harmony === "guitar" ? index * .035 : 0;
        add("chords", at + delay, p, len * (style === "ballad" ? .86 : .55) - delay, at % 2 ? .25 : .35);
      });
    }
    if ((chorus && density > .4) || role === "bridge" || density > .8 || bars.length === 1)
      for (const pitch of [voicing[0], voicing[2]]) add("strings", 0, pitch + 12, 3.86, .26);
  });
  // Stable per-bar choices let lyric edits change the relevant accents without moving the others.
  let hash = 0;
  for (const char of JSON.stringify([work.bpm, work.key, style, band.mode, band.harmony, band.density,
    band.locks, band.seed, work.sections, work.notes.map(n => [n.beat, n.pitch, n.length]), cues, ...(wave ? [wave] : [])]))
    hash = (Math.imul(31, hash) + char.charCodeAt(0)) >>> 0;
  return { version: 1, seed: band.seed, source: hash.toString(16), chords: chords.map(c => c.name),
    events: events.sort((a, b) => a.beat - b.beat) };
}

// Saving a new mix must preserve authored fills, dynamics and drum accents.
export function arrangementForSave(work: Work) {
  const next = arrange(work);
  return next && work.arrangement?.source === next.source &&
    work.arrangement.version === next.version ? work.arrangement : next;
}

export function backingFor(work?: Work) {
  if (!work?.mood) return;
  const { band, rhythmSection, style } = work.mood;
  const info = { bpm: work.bpm, key: work.key, style, sections:work.sections };
  if (!band) return rhythmSection ? info : undefined;
  if (band.mode === "off") return;
  const arrangement = work.arrangement ?? arrange(work);
  if (arrangement) return { ...info, band, arrangement };
}
