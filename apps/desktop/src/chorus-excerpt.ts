import { type Work } from "@momo/music-core";

// Keep the first sung two bars, including instrumental notes that mark rests.
// Voice preview uses a local time origin and never replaces the saved take.
export function chorusExcerpt(work: Work) {
  const ids = new Set(work.words.flatMap((w) => w.notes));
  const ordered = work.notes
    .filter((n) => ids.has(n.id))
    .sort((a, b) => a.beat - b.beat);
  const chorus = work.sections?.find(
    (s) =>
      s.role === "chorus" &&
      ordered.some((n) => n.beat >= s.start && n.beat < s.end),
  );
  const start = ordered.find((n) => !chorus || n.beat >= chorus.start)?.beat;
  if (start === undefined) throw Error("请先给主旋律配词。");
  const end = Math.min(start + 8, chorus?.end ?? work.bars * 4, work.bars * 4);
  const notes = [...work.notes].sort((a, b) => a.beat - b.beat)
    .filter((n) => n.beat >= start && n.beat < end)
    .map((n) => ({
      ...n,
      beat: n.beat - start,
      length: Math.min(n.length, end - n.beat),
    }));
  const use = new Set(notes.map((n) => n.id));
  const words = work.words
    .map((w) => ({ ...w, notes: w.notes.filter((id) => use.has(id)) }))
    .filter((w) => w.notes.length);
  return { ...work, notes, words, bars: (end - start) / 4 };
}
