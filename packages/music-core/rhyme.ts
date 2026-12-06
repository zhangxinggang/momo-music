import { pinyin } from "pinyin-pro";
import { getJyutpingList } from "to-jyutping";

// Broad Mandarin rhyme groups (十三辙). Keep the preceding characters for polyphones.
const finals = [
  "a ia ua", "o e uo", "ie üe ue ê", "i ü v er", "u",
  "ai uai", "ei ui uei", "ao iao", "ou iu iou", "an ian uan üan",
  "en in un ün uen", "ang iang uang", "eng ing ong iong ueng",
];
const families = new Map(finals.flatMap(group => group.split(" ").map(f => [f, group.split(" ")[0]] as const)));

export function endRhyme(line: string, cantonese = false) {
  const text = line.replace(/[^\p{Script=Han}]/gu, "");
  if (!text) return "";
  if (cantonese) {
    const syllable = getJyutpingList(text).at(-1)?.[1]?.replace(/[1-6]$/, "");
    // Keep syllabic nasals, vowel length and -p/-t/-k distinct in Jyutping.
    if (!syllable || syllable === "m" || syllable === "ng") return syllable ?? "";
    return syllable.replace(/^(?:gw|kw|ng|[bpmfdtnlgkhwzcsj])/, "");
  }
  const last = pinyin(text.slice(-8), { toneType: "none", type: "array", nonZh: "removed" }).at(-1);
  if (!last) return "";
  const final = last.replace(/^[jqxy]u/, "ü").replace(/^yu/, "ü")
    .replace(/^yi?ng$/, "ing").replace(/^yin$/, "in").replace(/^yi$/, "i")
    .replace(/^yong$/, "iong").replace(/^you$/, "iu").replace(/^y/, "i")
    .replace(/^wu$/, "u").replace(/^wei$/, "ui").replace(/^wen$/, "un").replace(/^w/, "u")
    .replace(/^(?:[zcs]h|[bpmfdtnlgkhjqxrzcs])/, "");
  return families.get(final) ?? "";
}
