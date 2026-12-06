import { clamp, type MoodBand, type MoodCategory, type MoodDraft, type MoodInterval, type MoodPoint, type Work } from "@momo/music-core";

export const defaultMoodCategories: MoodCategory[] = [
  { id: "excited", name: "兴奋" }, { id: "happy", name: "开心" }, { id: "hopeful", name: "期待" },
  { id: "relieved", name: "释然" }, { id: "calm", name: "平静" }, { id: "longing", name: "思念" },
  { id: "anxious", name: "焦虑" }, { id: "low", name: "低落" }, { id: "sad", name: "伤心" },
];

export type CurveInput = Pick<MoodDraft, "drawMode" | "curve" | "waveform" | "categories" | "bands">;
type Cubic = { start: MoodPoint; end: MoodPoint; first: MoodPoint; second: MoodPoint };

export function activeCurve(input: CurveInput) {
  return input.drawMode === "waveform" ? input.waveform ?? [] : input.curve;
}

// Re-lyricising or re-arranging a score should follow the wave that made it.
export function scoreDrawing(draft: MoodDraft): CurveInput {
  if (!draft.snapshot) return draft;
  const { waveform } = draft.snapshot;
  return waveform ? { drawMode: "waveform", waveform, curve: [] }
    : { drawMode: "state", curve: draft.curve, categories: draft.categories, bands: draft.bands };
}

export function moodCubics(points: readonly MoodPoint[]): Cubic[] {
  const slopes = points.slice(1).map((end, index) => {
    const start = points[index];
    return (end.y - start.y) / (end.x - start.x);
  });
  const tangents = points.map((_, index) => {
    const left = slopes[index - 1], right = slopes[index];
    if (left === undefined || right === undefined) return left ?? right ?? 0;
    // The harmonic mean limits each segment's tangents and holds local extrema.
    return left * right > 0 ? 2 / (1 / left + 1 / right) : 0;
  });
  return slopes.map((_, index) => {
    const start = points[index], end = points[index + 1];
    const dx = (end.x - start.x) / 3;
    return { start, end, first: { x: start.x + dx, y: start.y + dx * tangents[index] },
      second: { x: end.x - dx, y: end.y - dx * tangents[index + 1] } };
  });
}

function heightAt(segment: Cubic, x: number) {
  const { start, end, first, second } = segment;
  const t = clamp((x - start.x) / (end.x - start.x), 0, 1);
  const s = 1 - t;
  return s ** 3 * start.y + 3 * s ** 2 * t * first.y + 3 * s * t ** 2 * second.y + t ** 3 * end.y;
}

export function curveHeight(cubics: readonly Cubic[], x: number): number | undefined {
  if (!cubics.length || x < cubics[0].start.x || x > cubics.at(-1)!.end.x) return;
  let low = 0, high = cubics.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (cubics[middle].end.x < x) low = middle + 1;
    else high = middle;
  }
  return heightAt(cubics[low], x);
}

// Punch in a new passage without pulling the rest of a long, sparse envelope
// towards the pen. Keep a short transition either side of the stroke.
export function redrawWaveform(original: MoodPoint[], stroke: MoodPoint[]) {
  if (!original.length || !stroke.length) return stroke;
  const path = moodCubics(original);
  const left = stroke[0].x - .012, right = stroke.at(-1)!.x + .012;
  const before = original.filter(p => p.x < left);
  const after = original.filter(p => p.x > right);
  // A pair of points on either side keeps the new tangents local.
  for (const offset of [.008, 0]) {
    const x = left - offset, y = curveHeight(path, x);
    if (y !== undefined && x - (before.at(-1)?.x ?? -1) >= .002) before.push({ x, y });
    const u = right + offset, v = curveHeight(path, u);
    if (v !== undefined && (after[0]?.x ?? 2) - u >= .002) after.unshift({ x: u, y: v });
  }
  return [...before, ...stroke, ...after];
}

export function moodBandAt(bands: readonly MoodBand[], y: number) {
  return bands.find(band => y >= band.low && (y < band.high || band.high === 1 && y === 1));
}

export function moodBandPlacement(bands: readonly MoodBand[], categoryId: string, center: number, span: number, gap: number) {
  const rest = bands.filter(band => band.categoryId !== categoryId).sort((a, b) => a.low - b.low);
  const candidates: number[] = [];
  let low = 0;
  for (const edge of [...rest, { low: 1 + gap, high: 1 }]) {
    const high = edge.low - gap;
    if (high - low >= span - 1e-9) candidates.push(clamp(center - span / 2, low, Math.max(low, high - span)));
    low = edge.high + gap;
  }
  const position = candidates.sort((a, b) => Math.abs(a + span / 2 - center) - Math.abs(b + span / 2 - center))[0];
  if (position !== undefined) return { categoryId, low: position, high: Math.min(1, position + span) };
}

export function reorderMoodBands(bands: readonly MoodBand[], categoryId: string, targetId: string) {
  const slots = [...bands].sort((a, b) => b.low - a.low);
  const order = slots.map(band => band.categoryId);
  const from = order.indexOf(categoryId), to = order.indexOf(targetId);
  if (from < 0 || to < 0 || from === to) return;
  order.splice(from, 1);
  order.splice(to, 0, categoryId);
  return slots.map((slot, index) => ({ ...slot, categoryId: order[index] }));
}

export function moodTimeline(input: CurveInput): MoodInterval[] {
  const names = new Map((input.categories ?? defaultMoodCategories).map(category => [category.id, category.name]));
  const bands = input.drawMode === "waveform" ? [] : (input.bands ?? []).filter(band => names.has(band.categoryId));
  const boundaries = [...new Set(bands.flatMap(band => [band.low, band.high]))];
  const intervals: MoodInterval[] = [];
  for (const segment of moodCubics(activeCurve(input))) {
    const { start, end } = segment;
    const ascending = end.y > start.y;
    const crossings = boundaries.filter(boundary => boundary > Math.min(start.y, end.y) && boundary < Math.max(start.y, end.y))
      .sort((a, b) => ascending ? a - b : b - a).map(y => {
        let low = start.x, high = end.x;
        for (let step = 0; step < 30; step++) {
          const middle = (low + high) / 2;
          if ((heightAt(segment, middle) < y) === ascending) low = middle;
          else high = middle;
        }
        return { x: (low + high) / 2, y };
      });
    const cuts = [start, ...crossings, end];
    for (let index = 1; index < cuts.length; index++) {
      const from = cuts[index - 1], to = cuts[index];
      const band = moodBandAt(bands, (from.y + to.y) / 2);
      const category = band && names.get(band.categoryId);
      const low = Math.min(from.y, to.y), high = Math.max(from.y, to.y);
      const tail = intervals.at(-1);
      // Keep substantial turning points even in free-draw sections.
      if (tail && tail.category === category && (tail.to - tail.from) * (to.y - from.y) >= 0) {
        tail.end = to.x; tail.to = to.y;
        tail.low = Math.min(low, tail.low); tail.high = Math.max(high, tail.high);
      } else {
        intervals.push({ start: from.x, end: to.x, category, from: from.y, to: to.y, low, high });
      }
    }
  }
  return intervals;
}

export function moodInputSignature(draft: MoodDraft) {
  const names = new Map((draft.categories ?? defaultMoodCategories).map(category => [category.id, category.name]));
  // Preserve existing signatures byte-for-byte, and ignore edits to the inactive drawing.
  const drawing = draft.drawMode === "waveform"
    ? ["waveform", activeCurve(draft).map(({ x, y }) => [+x.toFixed(6), +y.toFixed(6)])] :
    [draft.curve, (draft.bands ?? []).toSorted((a, b) => a.low - b.low)
      .map(band => [band.low, band.high, names.get(band.categoryId)])];
  return JSON.stringify([...drawing, draft.scene, draft.durationSeconds, draft.instrument,
    ...(draft.pop?.strength ? [draft.pop.strength, draft.pop.seed] : []),
    ...(draft.style ? [draft.style] : []), ...(draft.gridMode ? [draft.gridMode] : []),
    ...(draft.tempoMultiplier && draft.tempoMultiplier !== 1 ? [draft.tempoMultiplier] : [])]);
}

export function snapshotDrawing(draft: MoodDraft) {
  return {
    inputSignature: moodInputSignature(draft),
    ...(draft.drawMode === "waveform" ? {
      waveform: activeCurve(draft).map(({ x, y }) => ({ x, y })),
      // The inactive state curve may still be a performance analysis.
      autoCurve: draft.snapshot?.autoCurve,
    } : {}),
  };
}

export function overlappingMood(timeline: readonly MoodInterval[], start: number, end: number) {
  return timeline.filter(interval => interval.start < end && interval.end > start);
}

export function dominantMood(timeline: readonly MoodInterval[], start: number, end: number) {
  const totals = new Map<string | undefined, number>();
  for (const interval of overlappingMood(timeline, start, end)) {
    const time = Math.min(end, interval.end) - Math.max(start, interval.start);
    totals.set(interval.category, (totals.get(interval.category) ?? 0) + time);
  }
  return [...totals].sort((a, b) => b[1] - a[1])[0]?.[0];
}

// Clip values as well as timestamps. A short lyric cannot inherit a whole verse's peak.
export function phraseState(timeline: readonly MoodInterval[], start: number, end: number, path: readonly Cubic[] = []) {
  return overlappingMood(timeline,start,end).map(part => {
    // A monotone interval can contain many bends. Sample the same cubic the
    // canvas draws. Old snapshots may carry only a compressed timeline.
    const value = (x:number) => curveHeight(path,x) ?? (part.from + (part.to-part.from) *
      clamp((x-part.start)/Math.max(1e-9,part.end-part.start),0,1));
    const left=Math.max(start,part.start), right=Math.min(end,part.end);
    const from=value(left), to=value(right);
    return {...part,start:left,end:right,from,to,low:Math.min(from,to),high:Math.max(from,to)};
  });
}

// Preserve the written notes and lyric anchors. Shape dynamics on the same clock
// as the canvas, including a freehand curve with no named bands.
export function followState(notes: {beat:number;velocity:number}[],beats:number,curve:MoodPoint[]) {
  const path=moodCubics(curve);
  if(!path.length || beats<=0)return;
  for(const note of notes){
    const y=curveHeight(path,note.beat/beats);
    if(y!==undefined)note.velocity=clamp(note.velocity*(.62+.71*y),.01,1);
  }
}

// Analyse existing notes on their exact clock. Keep anchors for the openings of
// sung lines, instrumental sections and the end, independent of drawing speed.
export function performanceCurve(work:Pick<Work,"words"|"notes"|"bars"|"sections">, phraseStarts: number[] = []):MoodPoint[] {
  const notes=work.notes;
  const beats=work.bars*4;
  if(!notes.length || !beats)return [];
  const anchors=new Set([0,...phraseStarts,...(work.sections??[]).map(s=>s.start)]);
  const byId=new Map(notes.map(n=>[n.id,n]));
  let first=true;
  for(const word of work.words){
    const n=byId.get(word.notes[0]);
    if(first && n)anchors.add(n.beat);
    first=word.text.includes("\n");
  }
  const starts=[...anchors].filter(t=>t>=0 && t<beats).sort((a,b)=>a-b);
  const values=notes.map(n=>n.pitch);
  const lo=Math.min(...values), span=Math.max(1,Math.max(...values)-lo);
  const points:MoodPoint[]=[];
  for(const [i,start] of starts.entries()){
    const end=starts[i+1]??beats;
    const segment=notes.filter(n=>n.beat>=start && n.beat<end);
    const section=work.sections?.find(s=>s.start<=start && start<s.end);
    const boost=section?.role==="chorus"?.15:section?.role==="intro"||section?.role==="outro"?-.12:0;
    const energy=(note:typeof notes[number])=>.52*(note.pitch-lo)/span+.36*note.velocity+boost;
    const avg=segment.reduce((a,n)=>a+energy(n),0)/Math.max(1,segment.length);
    points.push({x:start/beats,y:clamp(avg,.04,.98)});
    const peak=segment.filter(n=>n.beat>=start+1 && n.beat<=end-1).sort((a,b)=>energy(b)-energy(a))[0];
    if(peak && energy(peak)>avg+.12)points.push({x:peak.beat/beats,y:clamp(energy(peak),.04,.98)});
  }
  points.push({x:1,y:work.sections?.at(-1)?.role==="outro"?.05:points.at(-1)!.y});
  return points;
}

// Use unfilled phrase onsets while asking for lyrics, then refine the anchors
// with the actual sung words. Never overwrite a curve drawn by the user.
export function syncPerformanceCurve(work: Work, phraseStarts: number[] = []) {
  const draft = work.mood;
  if (!draft?.snapshot || draft.drawMode === "waveform" || (draft.curve.length && !draft.snapshot.autoCurve)) return;
  draft.curve = performanceCurve(work, phraseStarts);
  draft.snapshot.autoCurve = true;
  draft.snapshot.timeline = moodTimeline(draft);
  draft.snapshot.inputSignature = moodInputSignature({...draft,instrument:draft.snapshot.instrument});
}
