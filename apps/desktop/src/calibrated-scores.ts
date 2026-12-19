import type { LyricCue } from "@momo/music-core";
import type { Sound } from "./scores";

type Phrase = [number[], number[], string[]];
// Transcribed melody, note values in quarter notes, sung units in performance order.
// A blank unit continues the previous syllable. The final note in each phrase
// holds for its written value before the next row starts.
const star: Phrase[] = [
  [
    [60, 60, 67, 67, 69, 69, 67],
    [1, 1, 1, 1, 1, 1, 2],
    ["Twin", "kle, ", "twin", "kle, ", "lit", "tle ", "star"],
  ],
  [
    [65, 65, 64, 64, 62, 62, 60],
    [1, 1, 1, 1, 1, 1, 2],
    ["How ", "I ", "won", "der ", "what ", "you ", "are"],
  ],
  [
    [67, 67, 65, 65, 64, 64, 62],
    [1, 1, 1, 1, 1, 1, 2],
    ["Up ", "a", "bove ", "the ", "world ", "so ", "high"],
  ],
  [
    [67, 67, 65, 65, 64, 64, 62],
    [1, 1, 1, 1, 1, 1, 2],
    ["Like ", "a ", "dia", "mond ", "in ", "the ", "sky"],
  ],
];
star.push(star[0], star[1]);
const birthday: Phrase[] = [
  [
    [55, 55, 57, 55, 60, 59],
    [0.75, 0.25, 1, 1, 1, 2],
    ["Hap", "py ", "birth", "day ", "to ", "you"],
  ],
  [
    [55, 55, 57, 55, 62, 60],
    [0.75, 0.25, 1, 1, 1, 2],
    ["Hap", "py ", "birth", "day ", "to ", "you"],
  ],
  [
    [55, 55, 67, 64, 60, 59, 57],
    [0.75, 0.25, 1, 1, 1, 1, 2],
    ["Hap", "py ", "birth", "day, ", "dear ", "my ", "friend"],
  ],
  [
    [65, 65, 64, 60, 62, 60],
    [0.75, 0.25, 1, 1, 1, 2],
    ["Hap", "py ", "birth", "day ", "to ", "you"],
  ],
];
export function calibratedScore(name: string, repeats = 1) {
  const phrases =
    name === "小星星" ? star : name === "祝你生日快乐" ? birthday : undefined;
  if (!phrases) return;
  const bpm = name === "小星星" ? 100 : 108;
  let beat = 0;
  const lyrics: LyricCue[] = [],
    units: LyricCue[] = [],
    notes: Sound[] = [];
  for (let repeat = 0; repeat < repeats; repeat++)
    for (const [pitches, lengths, syllables] of phrases) {
      lyrics.push({ at: (beat * 60) / bpm, text: syllables.join("") });
      pitches.forEach((pitch, i) => {
        const at = (beat * 60) / bpm;
        notes.push({
          beat: at,
          pitch,
          length: (lengths[i] * 60) / bpm,
          velocity: 0.75,
        });
        if (syllables[i]) units.push({ at, text: syllables[i] });
        beat += lengths[i];
      });
    }
  return { notes, lyrics, units };
}
