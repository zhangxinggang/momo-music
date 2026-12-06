import type { Work } from "@momo/music-core";
import { workUnitCues } from "@momo/music-core/lyric-timing";
const esc = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const div = 480,
  bar = 4 * div;
const noteValues = [
  ["whole", bar], ["half", div * 2], ["quarter", div], ["eighth", div / 2],
  ["16th", div / 4], ["32nd", div / 8], ["64th", div / 16],
] as const;
const figures = noteValues.flatMap(([name, ticks]) =>
  [0, 1, 2].map(dots => ({ name, dots, ticks: ticks * (2 - 2 ** -dots) })),
).filter(f => Number.isInteger(f.ticks)).sort((a, b) => b.ticks - a.ticks);

// Deliver one voice, preserving score origin, rests and melismas. Split notes
// at measure boundaries and tie them back together for external vocal editors.
export function vocalMusicXml(work: Work) {
  const cues = workUnitCues(work).map((c) => ({
    tick: Math.round(((c.at * work.bpm) / 60) * div),
    text: c.text.trim(),
  }));
  if (!cues.length) throw Error("请先给主旋律配词。");
  const byId = new Map(work.notes.map((n) => [n.id, n]));
  const sorted = work.words
    .flatMap((w) => w.notes.map((id) => byId.get(id)).filter((n) => !!n))
    .sort((a, b) => a.beat - b.beat || b.pitch - a.pitch)
    .filter((n, i, all) => i === 0 || n.beat !== all[i - 1].beat);
  const total = Math.round(work.bars * bar);
  const pieces: {
    start: number;
    end: number;
    pitch?: number;
    text?: string;
    extend?: boolean;
  }[] = [];
  let last = 0,
    ci = 0;
  sorted.forEach((n, i) => {
    const start = Math.round(n.beat * div),
      end = Math.min(
        total,
        Math.round((sorted[i + 1]?.beat ?? Infinity) * div),
        Math.round((n.beat + n.length) * div),
      );
    if (end <= start) return;
    if (last < start) pieces.push({ start: last, end: start });
    const local: { tick: number; text: string }[] = [];
    while (ci < cues.length && cues[ci].tick < end) {
      if (cues[ci].tick >= start) local.push(cues[ci]);
      ci++;
    }
    if (!local.length)
      pieces.push({ start, end, pitch: n.pitch, extend: true });
    else
      local.forEach((c, j) =>
        pieces.push({
          start: c.tick,
          end: local[j + 1]?.tick ?? end,
          pitch: n.pitch,
          text: c.text,
        }),
      );
    last = end;
  });
  if (last < total) pieces.push({ start: last, end: total });
  const measures: string[][] = [];
  for (const p of pieces)
    for (let at = p.start; at < p.end; ) {
      const m = Math.floor(at / bar),
        remaining = Math.min(p.end, (m + 1) * bar) - at,
        figure = figures.find(f => f.ticks === remaining) ??
          (remaining % 30 === 0 ? figures.find(f => f.ticks < remaining && (remaining-f.ticks)%30 === 0) : undefined),
        end = at + (figure?.ticks ?? remaining),
        v = p.pitch;
      const steps = "CCDDEFFGGAAB",
        pc = (v ?? 0) % 12;
      const pitch =
        v === undefined
          ? "<rest/>"
          : `<pitch><step>${steps[pc]}</step>${[1, 3, 6, 8, 10].includes(pc) ? "<alter>1</alter>" : ""}<octave>${Math.floor(v / 12) - 1}</octave></pitch>`;
      const ties =
        v === undefined
          ? []
          : [
              ...(at > p.start ? ["stop"] : []),
              ...(end < p.end ? ["start"] : []),
            ];
      const lyric =
        p.text && at === p.start
          ? `<lyric><text>${esc(p.text)}</text></lyric>`
          : p.extend
            ? "<lyric><extend/></lyric>"
            : "";
      (measures[m] ??= []).push(
        `<note>${pitch}<duration>${end - at}</duration>${ties.map((t) => `<tie type="${t}"/>`).join("")}<voice>1</voice>${figure ? `<type>${figure.name}</type>${"<dot/>".repeat(figure.dots)}` : ""}${ties.length ? `<notations>${ties.map((t) => `<tied type="${t}"/>`).join("")}</notations>` : ""}${lyric}</note>`,
      );
      at = end;
    }
  return `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><work><work-title>${esc(work.title)}</work-title></work><part-list><score-part id="P1"><part-name>Vocal</part-name></score-part></part-list><part id="P1">${measures.map((rows, i) => `<measure number="${i + 1}">${i === 0 ? `<attributes><divisions>${div}</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${Math.round(work.bpm * 10) / 10}</per-minute></metronome></direction-type><sound tempo="${work.bpm}"/></direction>` : ""}${rows.join("")}</measure>`).join("")}</part></score-partwise>`;
}
