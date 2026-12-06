<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { readWorkLyricLines } from "./manual-notation";
import { clamp, seconds, uid, type Work, type MoodBand, type MoodDraft, type MoodPoint } from "@momo/music-core";
import PlaybackSeek from "./PlaybackSeek.vue";
import { activeCurve, curveHeight, defaultMoodCategories, moodBandAt, moodBandPlacement, moodCubics, redrawWaveform, reorderMoodBands, type CurveInput } from "@momo/music-core/mood-curve";
import { clockLabel } from "@momo/music-core/mood";

type CanvasData = Partial<CurveInput>;
const props = defineProps<{ draft: MoodDraft; work: Work; disabled: boolean; stale: boolean; position: number | null; finished: boolean }>();
const emit = defineEmits<{ change: [data: CanvasData]; play: [from: number]; stop: [] }>();
const svg = ref<SVGSVGElement>();
const size = ref({ width: 800, height: 342 });
const stroke = ref<MoodPoint[]>();
const cursor = ref<MoodPoint>();
const selected = ref<number>();
const waveform = computed(() => props.draft.drawMode === "waveform");
const drawn = computed(() => activeCurve(props.draft));
const edits = ref<{ state: CanvasData[]; waveform: CanvasData[] }>({ state: [], waveform: [] });
const history = computed(() => edits.value[props.draft.drawMode ?? "state"]);
const dragged = ref<string>();
const preview = ref<MoodBand>();
const previewOrder = ref<MoodBand[]>();
const plotElement = ref<HTMLElement>();
const libraryElement = ref<HTMLElement>();
const returning = ref(false);
const message = ref("");
const renameMode = ref(false);
const editingName = ref<{ id?: string; text: string }>();
const nameInput = ref<HTMLInputElement>();
const descriptionId = useId();
const nameId = useId();
const surface = useId();
const moodColors = ["#fc79be", "#ffb882", "#eedb8b", "#83e4ae", "#57f1dc", "#70c6ff", "#9a86ff", "#b094ec", "#9badd5"];
const categories = computed(() => props.draft.categories ?? defaultMoodCategories);
const bandColors = computed(() => new Map(categories.value.map((c, i) => [c.id, moodColors[i % moodColors.length]])));
const names = computed(() => new Map(categories.value.map(category => [category.id, category.name])));
const bands = computed(() => waveform.value ? [] : props.draft.bands ?? []);
const visible = computed(() => {
  if (!stroke.value) return drawn.value;
  return waveform.value && moving === undefined ? redrawWaveform(drawn.value, stroke.value) : stroke.value;
});
const segments = computed(() => moodCubics(visible.value));
const frame = computed(() => {
  const left = waveform.value ? 48 : bands.value.length || dragged.value ? (size.value.width < 440 ? 85 : 117) : 18;
  const right = Math.max(left + 1, size.value.width - 20);
  const top = 12, bottom = Math.max(top + 1, size.value.height - 32);
  return { left, right, top, bottom, width: right - left, height: bottom - top };
});
const px = (x: number) => frame.value.left + x * frame.value.width;
const py = (y: number) => frame.value.bottom - (waveform.value ? (1 + y) / 2 : y) * frame.value.height;
const xy = ({ x, y }: MoodPoint) => `${px(x)},${py(y)}`;
const path = computed(() => visible.value.length
  ? "M " + xy(visible.value[0]) + segments.value.map(({ first, second, end }) => ` C ${xy(first)} ${xy(second)} ${xy(end)}`).join("")
  : "");
const envelope = computed(() => !waveform.value && visible.value.length > 1
  ? `${path.value} V${frame.value.bottom} H${px(visible.value[0].x)} Z` : "");
const waveBars = computed(() => {
  if (!waveform.value || !segments.value.length) return "";
  const count = Math.ceil(frame.value.width / 4);
  const bars = [];
  for (let i = 0; i < count; i++) {
    const x = (i + .5) / count;
    const y = curveHeight(segments.value, x);
    if (y !== undefined) bars.push(`M${px(x)} ${py(y)}V${py(-y)}`);
  }
  return bars.join("");
});
const examples = [
  { name: "渐强", levels: [.09, .18, .36, .52, .8, .95] },
  { name: "渐弱", levels: [.94, .82, .6, .46, .23, .08] },
  { name: "先扬后收", levels: [.12, .34, .76, .96, .64, .32, .08] },
  { name: "两次推进", levels: [.12, .38, .7, .44, .21, .53, .95, .78, .15] },
].map(({ name, levels }) => ({ name, points: levels.map((y, i) => ({ x: i / (levels.length - 1), y })) }));
const duration = computed(() => seconds(props.work));
const playhead = computed(() => {
  if (props.position === null || props.stale || stroke.value || !duration.value) return;
  const x = clamp(props.position / duration.value, 0, 1);
  return { x, y: curveHeight(segments.value, x) };
});
const currentPoint = computed(() => playhead.value ?? cursor.value ?? (selected.value === undefined ? undefined : visible.value[selected.value]));
const amplitude = computed(() => {
  if (currentPoint.value?.y !== undefined) return "强度 " + Math.round(currentPoint.value.y * 100) + "%";
  if (currentPoint.value || !drawn.value.length) return "强度 —";
  return "峰值 " + Math.round(Math.max(...drawn.value.map(p => p.y)) * 100) + "%";
});
const rows=computed(()=>readWorkLyricLines(props.work));
const sung = computed(() => new Set(props.work.words.flatMap(word => word.notes)));
const cursorInfo=computed(()=>{
  if(!currentPoint.value || props.stale || stroke.value || !props.work.notes.length)return "";
  const t=currentPoint.value.x*duration.value;
  const beat=t*props.work.bpm/60;
  const section=props.work.sections?.find(s=>beat>=s.start && beat<s.end);
  const line=rows.value.findLast(row=>row.at<=t+.01);
  const title=section && ({intro:"前奏",verse:"主歌",bridge:"过渡",chorus:"副歌",outro:"尾奏"})[section.role];
  const active=props.work.notes.filter(n=>n.beat<=beat+.0001 && n.beat+n.length>beat);
  const voice=active.find(n=>sung.value.has(n.id));
  const note=voice ?? active[0];
  const text=line && (voice || (!sung.value.size && note && (!section || line.at>=section.start*60/props.work.bpm-.01))) ? line.text : "";
  return [title,text,note && "MIDI "+note.pitch].filter(Boolean).join(" · ");
});
const currentBand = computed(() => currentPoint.value?.y === undefined ? undefined : moodBandAt(bands.value, currentPoint.value.y));
const tickMarks = computed(() => frame.value.width < 170 ? [0, 1] : [0, .25, .5, .75, 1]);
const time = (x: number) => clockLabel(x * (props.draft.snapshot && !props.stale ? duration.value : props.draft.durationSeconds));
let pointer: number | undefined;
let moving: number | undefined;
let categoryPointer: { id: string; pointerId: number; x: number; y: number } | undefined;
let suppressCategoryClick = false;
let observer: ResizeObserver;

onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    const { width, height } = entry.contentRect;
    if (width && height) size.value = { width, height };
  });
  observer.observe(svg.value!);
});
onBeforeUnmount(() => observer?.disconnect());
watch([() => props.disabled, waveform], ([disabled, wave], [, previousWave]) => {
  if (!disabled && wave === previousWave) return;
  clearDrag();
  pointer = undefined;
  stroke.value = undefined;
  moving = undefined;
  if (wave === previousWave) return;
  selected.value = undefined;
  cursor.value = undefined;
  editingName.value = undefined;
  renameMode.value = false;
  message.value = "";
});
watch(editingName, () => nameInput.value?.select(), { flush: "post" });

function commit(change: CanvasData) {
  const { curve, categories, bands } = props.draft;
  history.value.push(waveform.value ? { waveform: props.draft.waveform } : { curve, categories, bands });
  if (history.value.length > 30) history.value.shift();
  emit("change", change);
}

function commitCurve(points: MoodPoint[]) {
  commit(waveform.value ? { waveform: points } : { curve: points });
}

function undo() {
  const previous = history.value.pop();
  if (!previous) return;
  selected.value = undefined;
  cursor.value = undefined;
  message.value = "";
  emit("change", previous);
}

function replaceCurve(points: MoodPoint[]) {
  selected.value = undefined;
  cursor.value = undefined;
  commitCurve(points);
}

function location(event: MouseEvent): MoodPoint {
  const box = svg.value!.getBoundingClientRect();
  const y = clamp((frame.value.bottom - event.clientY + box.top) / frame.value.height, 0, 1);
  return { x: clamp((event.clientX - box.left - frame.value.left) / frame.value.width, 0, 1),
    y: waveform.value ? Math.abs(2 * y - 1) : y };
}

function down(event: PointerEvent, index?: number) {
  if (props.disabled || pointer !== undefined || event.button !== 0) return;
  const box = svg.value!.getBoundingClientRect();
  const x = event.clientX - box.left, y = event.clientY - box.top;
  if (index === undefined && (x < frame.value.left - 1 || x > frame.value.right + 1 ||
      y < frame.value.top || y > frame.value.bottom)) return;
  const point = location(event);
  moving = index;
  selected.value = index;
  stroke.value = index === undefined ? [point] : [...drawn.value];
  cursor.value = index === undefined ? point : stroke.value[index];
  pointer = event.pointerId;
  svg.value!.setPointerCapture(pointer);
}

function movedPoint(points: MoodPoint[], index: number, point: MoodPoint) {
  const x = points[index].x;
  const low = index ? Math.min(x, points[index - 1].x + 0.002) : 0;
  const high = index + 1 < points.length ? Math.max(x, points[index + 1].x - 0.002) : 1;
  return { x: clamp(point.x, low, high), y: clamp(point.y, 0, 1) };
}

function extend(point: MoodPoint, last = false) {
  const points = stroke.value!;
  const previous = points.at(-1)!;
  if (point.x - previous.x >= (last ? 0.0001 : Math.max(0.002, 2 / frame.value.width))) points.push(point);
}

function move(event: PointerEvent) {
  if (props.disabled || dragged.value || pointer !== undefined && pointer !== event.pointerId) return;
  const point = location(event);
  if (pointer === event.pointerId && stroke.value) {
    if (moving === undefined) extend(point);
    else stroke.value[moving] = movedPoint(stroke.value, moving, point);
  } else if (!stroke.value) {
    const height = curveHeight(segments.value, point.x);
    if (height !== undefined) point.y = height;
  }
  cursor.value = moving === undefined ? point : stroke.value?.[moving];
}

function simplify(points: MoodPoint[]): MoodPoint[] {
  let max = (waveform.value ? 4 : 2) / frame.value.height, peak = 0;
  const first = points[0], last = points.at(-1)!;
  for (let index = 1; index < points.length - 1; index++) {
    const point = points[index];
    const y = first.y + (last.y - first.y) * (point.x - first.x) / (last.x - first.x);
    const error = Math.abs(point.y - y);
    if (error > max) { max = error; peak = index; }
  }
  if (!peak) return [first, last];
  return [...simplify(points.slice(0, peak + 1)).slice(0, -1), ...simplify(points.slice(peak))];
}

function finish() {
  const points = stroke.value;
  if (points && points.length > 1 && points.at(-1)!.x - points[0].x >= 0.002) {
    if (moving === undefined) {
      const line = simplify(points);
      commitCurve(waveform.value ? redrawWaveform(drawn.value, line) : line);
    } else if (points[moving].x !== drawn.value[moving].x || points[moving].y !== drawn.value[moving].y) commitCurve(points);
  }
  stroke.value = undefined;
  moving = undefined;
}

function up(event: PointerEvent) {
  if (pointer !== event.pointerId) return;
  if (moving === undefined && stroke.value) extend(location(event), true);
  pointer = undefined;
  finish();
}

function cancelPointer(event: PointerEvent) {
  if (pointer !== event.pointerId) return;
  pointer = undefined;
  moving = undefined;
  stroke.value = undefined;
  cursor.value = undefined;
}

function addPoint(event: MouseEvent) {
  if (props.disabled) return;
  const point = location(event);
  const points = [...drawn.value];
  const y = curveHeight(segments.value, point.x);
  if (y === undefined || Math.abs(py(y) - py(point.y)) > 14 ||
      points.some(existing => Math.abs(existing.x - point.x) * frame.value.width < 5)) return;
  point.y = y;
  const index = points.findIndex(existing => existing.x > point.x);
  if (index < 0) return;
  points.splice(index, 0, point);
  selected.value = index;
  commitCurve(points);
}

const offsets: Partial<Record<string, [number, number]>> = {
  ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, 0.02], ArrowDown: [0, -0.02],
};
function keyboard(event: KeyboardEvent, index?: number) {
  if (props.disabled || pointer !== undefined) return;
  const offset = offsets[event.key];
  if (index !== undefined) {
    const points = [...drawn.value];
    if (offset) {
      const { x, y } = points[index];
      points[index] = movedPoint(points, index, { x: x + offset[0], y: y + offset[1] });
      cursor.value = points[index];
      commitCurve(points);
    } else if (event.key === "Delete" && points.length > 2) {
      points.splice(index, 1);
      selected.value = undefined;
      cursor.value = undefined;
      commitCurve(points);
      svg.value?.focus();
    } else return;
  } else {
    const point = cursor.value ?? { x: 0, y: 0.5 };
    if (offset) cursor.value = { x: clamp(point.x + offset[0], 0, 1), y: clamp(point.y + offset[1], 0, 1) };
    else if (event.key === " ") {
      cursor.value = point;
      if (stroke.value) extend(point);
      else stroke.value = [point];
    } else if (event.key === "Enter") finish();
    else if (event.key === "Escape") { stroke.value = undefined; cursor.value = undefined; }
    else return;
  }
  event.preventDefault();
}

function place(id: string, center: number) {
  const next = moodBandPlacement(bands.value, id, center, 64 / 290, 3 / 290);
  if (!next) {
    message.value = "画布空间不足，可以移开或移出已有区间。";
    return;
  }
  const previous = bands.value.find(band => band.categoryId === id);
  if (previous && Math.abs(previous.low - next.low) < 1e-8) return;
  message.value = "";
  commit({ bands: [...bands.value.filter(band => band.categoryId !== id), next] });
}

function clearDrag() {
  categoryPointer = undefined;
  dragged.value = undefined;
  preview.value = undefined;
  previewOrder.value = undefined;
  returning.value = false;
}

function startDrag(event: PointerEvent, id: string) {
  suppressCategoryClick = false;
  if (props.disabled || stroke.value || renameMode.value || categoryPointer || event.button !== 0) return;
  categoryPointer = { id, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}

function inside(element: HTMLElement | undefined, event: PointerEvent) {
  const rect = element?.getBoundingClientRect();
  return !!rect && event.clientX >= rect.left && event.clientX <= rect.right &&
    event.clientY >= rect.top && event.clientY <= rect.bottom;
}

const removing = computed(() => !!dragged.value && bands.value.some(band => band.categoryId === dragged.value));
function moveCategory(event: PointerEvent) {
  const start = categoryPointer;
  if (!start || start.pointerId !== event.pointerId) return;
  if (!dragged.value && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return;
  dragged.value = start.id;
  cursor.value = undefined;
  returning.value = removing.value && inside(libraryElement.value, event);
  const onCanvas = inside(plotElement.value, event);
  const center = onCanvas ? location(event).y : 0;
  const target = onCanvas && removing.value ? moodBandAt(bands.value, center) : undefined;
  previewOrder.value = target && reorderMoodBands(bands.value, start.id, target.categoryId);
  preview.value = onCanvas ? previewOrder.value?.find(band => band.categoryId === start.id) ??
    moodBandPlacement(bands.value, start.id, center, 64 / 290, 3 / 290) : undefined;
}

function dropCategory(event: PointerEvent) {
  if (categoryPointer?.pointerId !== event.pointerId) return;
  moveCategory(event);
  const id = dragged.value;
  if (id) {
    suppressCategoryClick = true;
    if (previewOrder.value) commit({ bands: previewOrder.value });
    else if (inside(plotElement.value, event)) place(id, location(event).y);
    else if (returning.value) removeBand(id);
  }
  clearDrag();
}

function stepBand(band: MoodBand, step: -1 | 1) {
  const sorted = [...bands.value].sort((a, b) => b.low - a.low);
  const target = sorted[sorted.indexOf(band) + step];
  const next = target && reorderMoodBands(bands.value, band.categoryId, target.categoryId);
  if (next) commit({ bands: next });
}

function clickCategory(event: MouseEvent, id: string) {
  if (event.detail && suppressCategoryClick) { suppressCategoryClick = false; return; }
  if (renameMode.value) openName(id);
  else if (!bands.value.some(band => band.categoryId === id)) place(id, 0.5);
}

function removeBand(id: string) {
  message.value = "";
  commit({ bands: bands.value.filter(band => band.categoryId !== id) });
}

function openName(id?: string) {
  message.value = "";
  editingName.value = { id, text: id ? names.value.get(id) ?? "" : "" };
}

function saveName() {
  const edit = editingName.value;
  if (!edit) return;
  const name = edit.text.trim();
  if (!name || categories.value.some(category => category.id !== edit.id && category.name.toLowerCase() === name.toLowerCase())) {
    message.value = name ? "已有同名状态。" : "请输入状态名称。";
    return;
  }
  if (edit.id) {
    if (names.value.get(edit.id) !== name) commit({ categories: categories.value.map(category => category.id === edit.id ? { ...category, name } : category) });
  } else commit({ categories: [...categories.value, { id: uid(), name }] });
  editingName.value = undefined;
  message.value = "";
}
</script>

<template>
  <div class="mood-canvas" :class="{ 'wave-canvas': waveform }">
    <header class="canvas-head">
      <div class="draw-modes" role="group" aria-label="绘制方式">
        <button type="button" :aria-pressed="!waveform" :disabled="disabled || !!stroke || !!dragged"
          @click="waveform && emit('change', { drawMode: 'state' })">
          <svg viewBox="0 0 20 16" aria-hidden="true"><path d="M1 13 C5 13 5 3 9 3 S14 14 19 6" /></svg>
          状态曲线
        </button>
        <button type="button" :aria-pressed="waveform" :disabled="disabled || !!stroke || !!dragged"
          @click="!waveform && emit('change', { drawMode: 'waveform' })">
          <svg viewBox="0 0 20 16" aria-hidden="true"><path d="M1 7v2 M4 4v8 M7 1v14 M10 6v4 M13 3v10 M16 5v6 M19 7v2" /></svg>
          音乐波形
        </button>
      </div>
      <output class="readout">
        <span v-if="currentPoint">{{ time(currentPoint.x) }}</span>
        {{ waveform ? amplitude : currentBand ? names.get(currentBand.categoryId) : "自由绘制" }}
      </output>
      <span v-if="cursorInfo" class="cursor-info" :title="cursorInfo">{{cursorInfo}}</span>
      <p v-if="stale" class="stale">创作内容已修改，可重新生成。</p>
      <div class="canvas-tools">
        <button type="button" :disabled="disabled || !!stroke || !history.length" @click="undo">
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 2-4 4 4 4M2 6h7a4 4 0 0 1 0 8H7" /></svg>撤销
        </button>
        <button type="button" :disabled="disabled || !!stroke || !drawn.length" @click="replaceCurve([])">{{ waveform ? "清空波形" : "清空曲线" }}</button>
      </div>
    </header>
    <div ref="plotElement" class="mood-plot">
      <svg ref="svg" :viewBox="`0 0 ${size.width} ${size.height}`" role="group" :aria-label="waveform ? '音乐波形画布' : '状态画布'"
        :aria-describedby="descriptionId" :aria-disabled="disabled" :tabindex="disabled ? -1 : 0"
        @pointerdown="down($event)" @pointermove="move" @pointerup="up" @pointercancel="cancelPointer"
        @lostpointercapture="cancelPointer" @pointerleave="pointer === undefined && (cursor = undefined)"
        @dblclick="addPoint" @keydown="keyboard($event)">
        <desc :id="descriptionId">从左到右绘制。{{ waveform ? "离中线越远，音乐越强。可以分段重画。" : "" }}双击曲线添加控制点，拖动或用方向键调整，Delete 删除选中的控制点。用键盘绘制时，方向键移动光标，空格落点，回车完成。</desc>
        <defs>
          <linearGradient :id="surface + '-spectrum'">
            <stop stop-color="#57f1dc" /><stop offset=".36" stop-color="#64d9ff" />
            <stop offset=".69" stop-color="#a591ff" /><stop offset="1" stop-color="#fc79be" />
          </linearGradient>
          <linearGradient :id="surface + '-line'" :href="'#' + surface + '-spectrum'" gradientUnits="userSpaceOnUse"
            :x1="frame.left" :x2="frame.right" y1="0" y2="0" />
          <linearGradient :id="surface + '-wash'" x1="0" y1="0" x2="0" y2="1">
            <stop stop-color="#9a86ff" stop-opacity=".25" /><stop offset="1" stop-color="#57f1dc" stop-opacity=".02" />
          </linearGradient>
          <pattern :id="surface + '-subdivision'" patternUnits="userSpaceOnUse" :x="frame.left" :y="frame.top"
            :width="frame.width / 16" :height="frame.height / 16">
            <path :d="`M 0 ${frame.height / 16} V 0 H ${frame.width / 16}`" stroke="#8dbaff" stroke-opacity=".13" fill="none" />
          </pattern>
        </defs>
        <rect :x="frame.left" :y="frame.top" :width="frame.width" :height="frame.height"
          :fill="`url(#${surface}-subdivision)`" pointer-events="none" />
        <rect v-for="band in bands" :key="band.categoryId" x="0" :y="py(band.high)" :width="frame.right"
          :height="py(band.low) - py(band.high)" :fill="bandColors.get(band.categoryId)" class="mood-band" :class="{ 'is-current': band === currentBand }" />
        <path v-for="index in 9" :key="index" :d="`M ${frame.left} ${frame.bottom - (index - 1) * frame.height / 8} H ${frame.right}`"
          class="gridline" :class="{ 'wave-axis': waveform && index === 5 }" />
        <g v-if="waveform" aria-hidden="true">
          <text v-for="level in [1, .5, 0, -.5, -1]" :key="level" :x="frame.left - 9" :y="py(level) + 4" text-anchor="end"
            class="tick">{{ Math.abs(level) * 100 }}%</text>
        </g>
        <g v-for="tick in tickMarks" :key="tick">
          <path :d="`M ${px(tick)} ${frame.top} V ${frame.bottom}`" class="gridline" />
          <text :x="px(tick)" :y="frame.bottom + 20" :text-anchor="tick === 0 ? 'start' : tick === 1 ? 'end' : 'middle'" class="tick">{{ time(tick) }}</text>
        </g>
        <rect v-if="preview" x="0" :y="py(preview.high)" :width="frame.right" :height="py(preview.low) - py(preview.high)" class="band-preview" />
        <g v-if="!visible.length && !dragged" class="plot-invitation" pointer-events="none"
           :transform="`translate(${frame.left + frame.width / 2} ${frame.top + frame.height / 2})`">
          <g :transform="`translate(0 -29) scale(${Math.min(1, frame.width / 380)})`" aria-hidden="true"
             :stroke="`url(#${surface}-spectrum)`" fill="none" stroke-width="2.4" stroke-linecap="round">
            <path v-if="waveform" stroke-width="4"
              d="M-108 -2v4m9 -8v12m9 -17v22m9 -31v40m9 -44v48m9 -40v32m9 -26v20m9 -15v10m9 -13v16m9 -24v32m9 -37v42m9 -48v54m9 -60v66m9 -57v48m9 -40v32m9 -25v18m9 -14v10m9 -12v14m9 -19v24m9 -32v40m9 -36v32m9 -26v20m9 -16v12m9 -8v4" />
            <g v-else>
              <path d="M-132 13 C-96 13 -100 -19 -69 -19 S-38 17 -8 17 S22 -28 58 -28 S92 10 132 10" />
              <path opacity=".3" d="M-132 22 C-96 22 -100 -5 -69 -5 S-38 24 -8 24 S22 -11 58 -11 S92 18 132 18" />
              <g fill="#101529" stroke-width="2">
                <circle cx="-69" cy="-19" r="4" stroke="#65d7ff" />
                <circle cx="-8" cy="17" r="4" stroke="#83b7ff" />
                <circle cx="58" cy="-28" r="4" stroke="#ad8df3" />
              </g>
            </g>
          </g>
          <text y="28" text-anchor="middle">{{ waveform ? '从左向右，画出音乐的强弱' : '从左向右，画出此刻的状态' }}</text>
          <text v-if="frame.width > 250" class="gesture-hint" y="53" text-anchor="middle">
            {{ waveform ? '离中线越远，力度越强' : '按住拖动绘制，双击曲线添加控制点' }}
          </text>
        </g>
        <path v-if="envelope" :d="envelope" pointer-events="none" :fill="`url(#${surface}-wash)`" />
        <g v-if="waveform && path" aria-hidden="true" :stroke="`url(#${surface}-line)`">
          <path class="wave-bars" :d="waveBars" />
          <path class="wave-reflection" :d="path" :transform="`translate(0 ${py(0) * 2}) scale(1 -1)`" />
        </g>
        <g v-if="path" pointer-events="none" :stroke="`url(#${surface}-line)`">
          <path :d="path" class="mood-line line-glow" />
          <path :d="path" class="mood-line" />
        </g>
        <path v-if="currentPoint" :d="`M ${px(currentPoint.x)} ${waveform || currentPoint.y === undefined ? frame.top : py(currentPoint.y)} V ${frame.bottom}`" class="time-marker" />
        <circle v-if="cursor && !playhead" :cx="px(cursor.x)" :cy="py(cursor.y)" r="3" class="cursor" />
        <circle v-if="waveform && cursor && !playhead" :cx="px(cursor.x)" :cy="py(-cursor.y)" r="3" class="cursor" />
        <g v-for="(point, index) in drawn" v-show="!stroke || moving !== undefined" :key="index"
          role="button" :tabindex="disabled ? -1 : 0" :aria-label="`${time(point.x)} 控制点${waveform ? ' 强度 ' + Math.round(point.y * 100) + '%' : ''}`" class="point"
          :class="{ 'is-selected': index === selected }" :transform="`translate(${xy(visible[index] ?? point)})`"
          @focus="selected = index; cursor = point" @pointerdown.stop="down($event, index)" @dblclick.stop
          @keydown.stop="keyboard($event, index)">
          <circle r="11" class="point-hit" /><circle r="4" class="point-dot" />
          <g v-if="waveform" :transform="`translate(0 ${(visible[index] ?? point).y * frame.height})`">
            <circle r="11" class="point-hit" /><circle r="3" class="point-dot reflected" />
          </g>
        </g>
        <circle v-if="playhead?.y !== undefined" :cx="px(playhead.x)" :cy="py(playhead.y)" r="5" class="playing-dot" />
      </svg>
      <div v-for="band in bands" :key="band.categoryId" class="band-controls"
        :style="{ top: py((band.high + band.low) / 2) + 'px', '--band-color': bandColors.get(band.categoryId) }">
        <button type="button" class="band-label" :title="names.get(band.categoryId)"
          :disabled="disabled || !!stroke"
          :aria-label="`${names.get(band.categoryId)}，拖动或用上下方向键移动`"
          @pointerdown="startDrag($event, band.categoryId)" @pointermove="moveCategory" @pointerup="dropCategory"
          @pointercancel="clearDrag" @lostpointercapture="clearDrag"
          @keydown.up.prevent="stepBand(band, -1)"
          @keydown.down.prevent="stepBand(band, 1)">
          {{ names.get(band.categoryId) }}
        </button>
        <button type="button" class="band-remove" :aria-label="`移出${names.get(band.categoryId)}`"
          :disabled="disabled || !!stroke" @click="removeBand(band.categoryId)">×</button>
      </div>
    </div>
    <div v-if="draft.snapshot && work.notes.length" class="curve-transport">
      <button type="button" class="cta" :disabled="position === null && (disabled || stale)"
        @click="position === null ? emit('play',0) : emit('stop')">
        {{ position === null ? "▶ 播放" : "■ 停止" }}
      </button>
      <PlaybackSeek :label="waveform ? '音乐波形播放进度' : '状态曲线播放进度'" :duration="duration" :position="position ?? (finished ? duration : 0)"
        :disabled="disabled || stale" @seek="emit('play',$event)" />
    </div>
    <section v-if="waveform" class="mood-library wave-library" aria-label="波形示例">
      <div class="examples">
        <strong>波形示例</strong>
        <button v-for="example in examples" :key="example.name" type="button" :disabled="disabled || !!stroke"
          :title="'使用「' + example.name + '」替换当前波形，可撤销'" @click="replaceCurve(example.points)">
          <svg viewBox="0 0 36 18" aria-hidden="true">
            <path v-for="point in example.points" :key="point.x" :d="`M${point.x * 32 + 2} ${9 - point.y * 8}v${point.y * 16}`" />
          </svg>
          {{ example.name }}
        </button>
      </div>
      <p>离中线越远，音区越高、节奏越密，歌词也会随之展开。上下两侧都能画，支持局部重画。</p>
    </section>
    <section v-else ref="libraryElement" class="mood-library" :class="{ 'drop-target': returning }" aria-label="状态库">
      <div class="library-head">
        <strong>状态库</strong>
        <div class="canvas-tools">
          <button type="button" :disabled="disabled || !!stroke" @click="openName()">＋ 添加状态</button>
          <button type="button" :disabled="disabled || !!stroke" :aria-pressed="renameMode"
            @click="renameMode = !renameMode; editingName = undefined; message = renameMode ? '选择一个状态改名。' : ''">
            {{ renameMode ? "完成改名" : "改名" }}
          </button>
        </div>
      </div>
      <div class="mood-chips">
        <button v-for="category in categories" :key="category.id" type="button" class="mood-chip"
          :style="{ '--band-color': bandColors.get(category.id) }"
          :disabled="disabled || !!stroke"
          :aria-pressed="renameMode ? undefined : bands.some(band => band.categoryId === category.id)"
          @pointerdown="startDrag($event, category.id)" @pointermove="moveCategory" @pointerup="dropCategory"
          @pointercancel="clearDrag" @lostpointercapture="clearDrag" @click="clickCategory($event, category.id)">
          {{ category.name }}
        </button>
      </div>
      <form v-if="editingName" class="category-form" @submit.prevent="saveName" @keydown.esc.stop="editingName = undefined; message = ''">
        <label :for="nameId">状态名称</label>
        <input :id="nameId" ref="nameInput" v-model="editingName.text" required maxlength="24" :disabled="disabled" />
        <button type="submit" :disabled="disabled">保存</button>
        <button type="button" :disabled="disabled" @click="editingName = undefined; message = ''">取消</button>
      </form>
      <p role="status">{{ message || (removing ? "拖到这里移出状态区间" : "拖到画布加入区间，拖回这里移出。") }}</p>
    </section>
  </div>
</template>

<style scoped>
.mood-canvas { display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; overflow: auto; background: #0c1121; }
.canvas-head, .library-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; }
.canvas-head { padding: 10px 16px 3px; }
.canvas-tools button { display:inline-flex; align-items:center; gap:5px; }
.canvas-tools svg { fill:none; stroke:currentColor; stroke-linecap:round; stroke-linejoin:round; stroke-width:1.5; }
.canvas-tools, .mood-chips, .category-form { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
.readout { color: var(--mint); font-size: 13px; overflow-wrap: anywhere; }
.readout span, .tick { color: var(--muted); font: 12px "Cascadia Mono", monospace; }
.readout span { margin-right: 6px; }
.stale { color: var(--muted); font-size: 12px; margin: 0; }
.mood-canvas button { font-size: 12px; padding: 3px 7px; }
.draw-modes, .examples, .draw-modes button, .examples button { display: flex; align-items: center; gap: 6px; }
.draw-modes { background: #090c19; padding: 3px; border:1px solid #29344e; border-radius: 10px; gap: 2px; }
.draw-modes button { background: transparent; border-color: transparent; color: var(--muted); padding: 5px 9px; }
.draw-modes [aria-pressed="true"] { background: #15313a; color: #57f1dc; border-color: #29575e; }
.wave-canvas .draw-modes [aria-pressed="true"] { background: #29234c; color: #cbbfff; border-color: #584a99; }
.draw-modes svg, .examples svg { width: 18px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; }
.examples { flex-wrap: wrap; gap: 8px; font-size: 13px; }
.examples button { padding: 5px 9px; }
.examples svg { width: 32px; height: 18px; stroke-width: 2.6; color: var(--mint); }
.wave-library p { line-height: 1.6; }
.cursor-info { flex:1; min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; font-size:12px; color:var(--mint); }
.playing-dot { fill: white; stroke: var(--mint); stroke-width: 3; pointer-events: none; }
.curve-transport { display:flex; align-items:center; gap:12px; padding:6px 12px; }
.curve-transport .playback-seek { flex:1; }
.mood-plot {
  position: relative; flex: 1; min-height: 300px;
  background: radial-gradient(ellipse 55% 65% at 53% 50%, #35296930, transparent),
    radial-gradient(ellipse 50% 75% at 25% 75%, #11526820, transparent);
}
@media (min-width: 761px) {
  .mood-plot { min-height: 210px; }
}
.mood-plot svg { position: absolute; inset: 0; width: 100%; height: 100%; cursor: crosshair; touch-action: none; user-select: none; }
.mood-plot svg[aria-disabled="true"] { cursor: default; }
.mood-plot svg:focus-visible { outline: 2px solid var(--mint); outline-offset: -2px; }
.mood-band { fill-opacity: .07; }
.mood-band.is-current { fill-opacity: .16; }
.band-preview { fill: #57f1dc1a; }
.band-preview { stroke: var(--mint); stroke-dasharray: 4 3; }
.gridline, .mood-line, .time-marker { fill: none; vector-effect: non-scaling-stroke; pointer-events: none; }
.gridline { stroke: #8baafa29; }
.wave-axis { stroke: #8798e47a; stroke-width: 1.5; }
.wave-bars, .wave-reflection { fill: none; stroke-width: 2.5; opacity: .32; pointer-events: none; }
.wave-reflection { stroke-width: 1.7; opacity: .86; }
.point-dot.reflected { opacity: .8; }
.tick { fill: #9ea9c0; }
.mood-line { stroke-width: 2.7; stroke-linecap: round; stroke-linejoin: round; }
.mood-line.line-glow { stroke-width: 10; opacity:.19; filter:blur(5px); }
.time-marker { stroke: var(--mint); opacity: .55; stroke-dasharray: 3 4; }
.plot-invitation { fill:#edf4ff; font-size:16px; font-weight:600; letter-spacing:.04em; }
.plot-invitation > g { filter:drop-shadow(0 0 6px #9279ff55); }
.plot-invitation .gesture-hint { fill:#99acca; font-size:12px; font-weight:400; }
.cursor { fill: #fff; stroke: #57f1dc; stroke-width:1.5; filter:drop-shadow(0 0 5px #57f1dc); pointer-events: none; }
.point { cursor: grab; }
.point-hit { fill: transparent; }
.point-dot { fill:#0c1121; stroke:#deebff; stroke-width:1.6; }
.point:focus-visible .point-dot, .point:hover .point-dot, .point.is-selected .point-dot {
  fill:#fff; stroke:#57f1dc; filter:drop-shadow(0 0 5px #57f1dc);
}
.point:focus-visible .point-hit, .point.is-selected .point-hit { fill:#57f1dc24; stroke:#57f1dc99; }
.band-controls { position: absolute; left: 5px; display: flex; align-items: center; gap: 2px; transform: translateY(-50%); }
.band-controls .band-label { max-width: 84px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: grab; }
.band-controls .band-remove { padding-inline: 4px; }
.mood-library { padding: 10px 16px 12px; border-top: 1px solid var(--line); background: var(--panel); }
.mood-library.drop-target { background: #243940; }
.library-head { font-size: 13px; }
.mood-chips, .category-form { margin-top: 6px; }
.mood-chip, .band-label { cursor: grab; touch-action: none; user-select: none; }
.mood-chip::before, .band-label::before {
  content:""; display:inline-block; width:6px; height:6px; border-radius:50%; vertical-align:2px;
  margin-right:6px; background:var(--band-color);
}
.mood-library .mood-chip { padding:5px 8px; color:#d1dff6; border-color:#303d59; background:#161f34; }
.mood-library .mood-chip:is([aria-pressed=true],:hover:enabled), .band-controls .band-label {
  color:var(--band-color); border-color:color-mix(in srgb, var(--band-color) 50%, transparent);
  background:color-mix(in srgb, var(--band-color) 10%, #0c1121);
}
.mood-library p { margin: 6px 0 0; color: var(--muted); font-size: 12px; }
.category-form input { width: 125px; }
.category-form label { font-size: 12px; }
@media (max-width: 650px) {
  .band-controls .band-label { max-width: 58px; }
}
</style>
