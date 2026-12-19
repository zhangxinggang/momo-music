import {
  alignLyricLines,
  lyricUnits,
  type LyricCue,
  type Note,
  type Work,
} from "@momo/music-core";

export const hasTimes = (text: string) =>
  /\[\d+:\d{2}(?:[.:]\d{1,3})?\]/.test(text);

// A line timestamp marks its first sung onset. Use only the existing vocal
// melody when editing an arrangement, keeping instrumental fills untouched.
export function editScoreLyrics(
  work: Work,
  source: string,
  cues: LyricCue[],
): Work {
  if (!work.words.length && work.previousLyricWords?.length)
    work = {
      ...work,
      words: work.previousLyricWords,
      previousLyricWords: undefined,
    };
  if (!source.trim())
    return {
      ...work,
      lyricText: undefined,
      scoreLyrics: undefined,
      words: [],
      vocal: undefined,
    };
  if (!work.words.length) {
    return {
      ...work,
      vocal: undefined,
      scoreLyrics: hasTimes(source) ? cues : undefined,
      lyricText: hasTimes(source) ? undefined : source,
    };
  }
  const notes = new Map(work.notes.map((n) => [n.id, n]));
  const sung = [...new Set(work.words.flatMap((w) => w.notes))]
    .map((id) => notes.get(id))
    .filter((n): n is Note => !!n)
    .sort((a, b) => a.beat - b.beat);
  const original: { at: number; text: string; words: Work["words"] }[] = [];
  for (const word of work.words) {
    const at = notes.get(word.notes[0])?.beat;
    if (at === undefined) continue;
    let line = original.at(-1);
    if (!line || line.text.endsWith("\n"))
      original.push((line = { at: (at * 60) / work.bpm, text: "", words: [] }));
    line.text += word.text;
    line.words.push(word);
  }
  const lines =
    cues.length || hasTimes(source)
      ? cues
      : source
          .split(/\r?\n/)
          .map((t) => t.trim())
          .filter(Boolean)
          .map((text, i, rows) => {
            if (rows.length !== original.length)
              throw Error("行数已变化，请先标记新句的起拍。");
            return { text, at: original[i].at };
          });
  const words = lines.flatMap((line, i) => {
    const group = sung.filter(
      (n) =>
        (n.beat * 60) / work.bpm >= line.at - 0.001 &&
        (n.beat * 60) / work.bpm < (lines[i + 1]?.at ?? Infinity) - 0.001,
    );
    if (!group.length)
      throw Error("第 " + (i + 1) + " 行没有可唱音符，请调整句首。");
    const old = original.find(
      (row) =>
        Math.abs(row.at - line.at) < 0.001 &&
        row.text.trim() === line.text.trim(),
    );
    const ids = old?.words.flatMap((w) => w.notes);
    const fitted =
      old &&
      ids?.length === group.length &&
      group.every((n) => ids.includes(n.id))
        ? old.words.map((w) => ({ ...w, text: w.text.replace(/\n+$/, "") }))
        : alignLyricLines([line.text], group);
    if (i + 1 < lines.length) fitted[fitted.length - 1].text += "\n";
    return fitted;
  });
  return {
    ...work,
    words,
    vocal: undefined,
    scoreLyrics: undefined,
    lyricText: undefined,
  };
}

export function workUnitCues(work: Work): LyricCue[] {
  const byId = new Map(work.notes.map((n) => [n.id, n]));
  return work.words
    .flatMap((word) => {
      const notes = [
        ...new Map(
          word.notes
            .map((id) => byId.get(id))
            .filter((n): n is Note => !!n)
            .sort((a, b) => a.pitch - b.pitch)
            .map((n) => [n.beat, n]),
        ).values(),
      ].sort((a, b) => a.beat - b.beat);
      const units = lyricUnits(word.text.replace(/\n+$/, ""));
      if (!notes.length || !units.length) return [];
      return units.map((text, i) => {
        let at =
          notes[Math.ceil((i * notes.length) / units.length)]?.beat ??
          notes[0].beat;
        if (units.length > notes.length) {
          const k = Math.ceil(((i + 1) * notes.length) / units.length) - 1,
            n = notes[k];
          const first = Math.floor((k * units.length) / notes.length),
            count = Math.floor(((k + 1) * units.length) / notes.length) - first;
          at =
            n.beat +
            ((i - first) *
              Math.min(n.length, (notes[k + 1]?.beat ?? Infinity) - n.beat)) /
              count;
        }
        return {
          at: (at * 60) / work.bpm,
          text:
            text +
            (word.text.includes("\n") && i === units.length - 1 ? "\n" : ""),
        };
      });
    })
    .sort((a, b) => a.at - b.at);
}

// Older practice-page edits saved a second lyrics layer. Migrate in memory;
// retain both the user's text and original note anchors if a line cannot fit.
export function migrateLyricLayers(work: Work): Work {
  if (!work.words?.length || !work.scoreLyrics?.length) return work;
  const rows = work.scoreLyrics;
  try {
    return editScoreLyrics(work, rows.map((row) => row.text).join("\n"), rows);
  } catch {
    return {
      ...work,
      previousLyricWords: work.words,
      words: [],
      vocal: undefined,
      lyricText: rows.map((row) => row.text).join("\n"),
      scoreLyrics: undefined,
    };
  }
}
