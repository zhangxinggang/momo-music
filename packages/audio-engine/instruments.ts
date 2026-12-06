const catalogue = [
  ["treble_upright_piano", "高音立式钢琴", "treble upright piano"],
  ["acoustic_piano", "原声钢琴", "acoustic piano"],
  ["acoustic_grand_piano", "大钢琴", "acoustic grand piano"],
  ["bright_acoustic_piano", "亮音大钢琴", "bright acoustic piano"],
  ["electric_grand_piano", "电钢琴", "electric grand piano"],
  ["honkytonk_piano", "酒吧钢琴", "honky-tonk piano"],
  ["electric_piano_1", "电钢琴1", "electric piano 1"],
  ["electric_piano_2", "电钢琴2", "electric piano 2"],
  ["celesta", "钢片琴", "celesta"],
  ["glockenspiel", "钟琴", "glockenspiel"],
  ["music_box", "八音盒", "music box"],
  ["vibraphone", "电颤琴", "vibraphone"],
  ["xylophone", "木琴", "xylophone"],
  ["dulcimer", "扬琴", "dulcimer"],
  ["harmonica", "口琴", "harmonica"],
  ["acoustic_guitar_nylon", "尼龙弦吉他", "acoustic guitar (nylon)"],
  ["acoustic_guitar_steel", "钢弦吉他", "acoustic guitar (steel)"],
  ["electric_guitar_jazz", "爵士乐电吉他", "electric guitar (jazz)"],
  ["electric_guitar_clean", "清音电吉他", "electric guitar (clean)"],
  ["acoustic_bass", "原声贝斯", "acoustic bass"],
  ["violin", "小提琴", "violin"],
  ["orchestral_harp", "竖琴", "orchestral harp"],
  ["soprano_sax", "高音萨克斯", "soprano sax"],
  ["piccolo", "短笛", "piccolo"],
  ["koto", "筝、古筝", "koto"],
  ["shanai", "唢呐", "shanai"],
  ["tinkle_bell", "铃铛", "tinkle bell"],
  ["synth_drum", "合成鼓", "synth drum"],
  ["bird_tweet", "鸟鸣声", "bird tweet"],
] as const;

export type InstrumentId = (typeof catalogue)[number][0];
export const instruments = catalogue.map(([id, name, english]) => ({
  id,
  name,
  english,
}));
export const defaultInstrument: InstrumentId = "acoustic_piano";

export function isPianoSample(id: InstrumentId) {
  return id === defaultInstrument || id === "treble_upright_piano";
}

// Two anchors per octave limit transposition while keeping the offline bank compact.
export const gmSamples = Array.from({ length: 11 }, (_, i) => {
  const octave = 2 + Math.floor(i / 2);
  const offset = i % 2 === 0 ? 0 : 5;
  return {
    pitch: (octave + 1) * 12 + offset,
    file: (offset === 0 ? "C" : "F") + octave + ".mp3",
  };
});
