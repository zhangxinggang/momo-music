import { clamp, type MoodBand, type MoodCategory, type MoodDraft, type MoodInterval, type MoodPoint } from "@momo/music-core";

export const defaultMoodCategories: MoodCategory[] = [
  { id: "excited", name: "兴奋" }, { id: "happy", name: "开心" }, { id: "hopeful", name: "期待" },
  { id: "relieved", name: "释然" }, { id: "calm", name: "平静" }, { id: "longing", name: "思念" },
  { id: "anxious", name: "焦虑" }, { id: "low", name: "低落" }, { id: "sad", name: "伤心" },
];

type CurveInput = Pick<MoodDraft, "curve" | "categories" | "bands">;
type Cubic = { start: MoodPoint; end: MoodPoint; first: MoodPoint; second: MoodPoint };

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
  const bands = (input.bands ?? []).filter(band => names.has(band.categoryId));
  const boundaries = [...new Set(bands.flatMap(band => [band.low, band.high]))];
  const intervals: MoodInterval[] = [];
  for (const segment of moodCubics(input.curve)) {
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
  return JSON.stringify([draft.curve, (draft.bands ?? []).toSorted((a, b) => a.low - b.low)
    .map(band => [band.low, band.high, names.get(band.categoryId)]), draft.scene, draft.durationSeconds, draft.instrument,
    ...(draft.pop?.strength ? [draft.pop.strength, draft.pop.seed] : []),
    ...(draft.style ? [draft.style] : []), ...(draft.gridMode ? [draft.gridMode] : []),
    ...(draft.tempoMultiplier && draft.tempoMultiplier !== 1 ? [draft.tempoMultiplier] : [])]);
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
