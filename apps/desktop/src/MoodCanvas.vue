<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { clamp, uid, type MoodBand, type MoodDraft, type MoodPoint } from "@momo/music-core";
import { curveHeight, defaultMoodCategories, moodBandAt, moodBandPlacement, moodCubics, reorderMoodBands } from "@momo/music-core/mood-curve";
import { clockLabel } from "@momo/music-core/mood";

type CanvasData = Pick<MoodDraft, "curve" | "categories" | "bands">;
const props = defineProps<{ draft: MoodDraft; disabled: boolean; stale: boolean }>();
const emit = defineEmits<{ change: [data: CanvasData] }>();
const svg = ref<SVGSVGElement>();
const size = ref({ width: 800, height: 342 });
const stroke = ref<MoodPoint[]>();
const cursor = ref<MoodPoint>();
const selected = ref<number>();
const history = ref<CanvasData[]>([]);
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
const categories = computed(() => props.draft.categories ?? defaultMoodCategories);
const names = computed(() => new Map(categories.value.map(category => [category.id, category.name])));
const bands = computed(() => props.draft.bands ?? []);
const visible = computed(() => stroke.value ?? props.draft.curve);
const segments = computed(() => moodCubics(visible.value));
const frame = computed(() => {
  const left = bands.value.length || dragged.value ? (size.value.width < 440 ? 85 : 117) : 18;
  const right = Math.max(left + 1, size.value.width - 20);
  const top = 12, bottom = Math.max(top + 1, size.value.height - 32);
  return { left, right, top, bottom, width: right - left, height: bottom - top };
});
const px = (x: number) => frame.value.left + x * frame.value.width;
const py = (y: number) => frame.value.bottom - y * frame.value.height;
const xy = ({ x, y }: MoodPoint) => `${px(x)},${py(y)}`;
const path = computed(() => visible.value.length
  ? "M " + xy(visible.value[0]) + segments.value.map(({ first, second, end }) => ` C ${xy(first)} ${xy(second)} ${xy(end)}`).join("")
  : "");
const currentPoint = computed(() => cursor.value ?? (selected.value === undefined ? undefined : visible.value[selected.value]));
const currentBand = computed(() => currentPoint.value && moodBandAt(bands.value, currentPoint.value.y));
const tickMarks = computed(() => frame.value.width < 170 ? [0, 1] : [0, .25, .5, .75, 1]);
const time = (x: number) => clockLabel(x * props.draft.durationSeconds);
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
watch(() => props.disabled, disabled => {
  if (!disabled) return;
  clearDrag();
  pointer = undefined;
  stroke.value = undefined;
  moving = undefined;
});
watch(editingName, () => nameInput.value?.select(), { flush: "post" });

function commit(change: Partial<CanvasData>) {
  const { curve, categories, bands } = props.draft;
  history.value.push({ curve, categories, bands });
  if (history.value.length > 30) history.value.shift();
  emit("change", { curve, categories, bands, ...change });
}

function undo() {
  const previous = history.value.pop();
  if (!previous) return;
  selected.value = undefined;
  cursor.value = undefined;
  message.value = "";
  emit("change", previous);
}

function clearCurve() {
  selected.value = undefined;
  cursor.value = undefined;
  commit({ curve: [] });
}

function location(event: MouseEvent): MoodPoint {
  const box = svg.value!.getBoundingClientRect();
  return { x: clamp((event.clientX - box.left - frame.value.left) / frame.value.width, 0, 1),
    y: clamp((frame.value.bottom - event.clientY + box.top) / frame.value.height, 0, 1) };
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
  stroke.value = index === undefined ? [point] : [...props.draft.curve];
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
  let max = 2 / frame.value.height, peak = 0;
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
    if (moving === undefined) commit({ curve: simplify(points) });
    else if (points[moving] !== props.draft.curve[moving] &&
      (points[moving].x !== props.draft.curve[moving].x || points[moving].y !== props.draft.curve[moving].y)) commit({ curve: points });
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
  const points = [...props.draft.curve];
  const y = curveHeight(segments.value, point.x);
  if (y === undefined || Math.abs(y - point.y) * frame.value.height > 14 ||
      points.some(existing => Math.abs(existing.x - point.x) * frame.value.width < 5)) return;
  point.y = y;
  const index = points.findIndex(existing => existing.x > point.x);
  if (index < 0) return;
  points.splice(index, 0, point);
  selected.value = index;
  commit({ curve: points });
}

const offsets: Partial<Record<string, [number, number]>> = {
  ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, 0.02], ArrowDown: [0, -0.02],
};
function keyboard(event: KeyboardEvent, index?: number) {
  if (props.disabled || pointer !== undefined) return;
  const offset = offsets[event.key];
  if (index !== undefined) {
    const points = [...props.draft.curve];
    if (offset) {
      const { x, y } = points[index];
      points[index] = movedPoint(points, index, { x: x + offset[0], y: y + offset[1] });
      cursor.value = points[index];
      commit({ curve: points });
    } else if (event.key === "Delete" && points.length > 2) {
      points.splice(index, 1);
      selected.value = undefined;
      cursor.value = undefined;
      commit({ curve: points });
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
    message.value = name ? "已有同名情绪。" : "请输入情绪名称。";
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
  <div class="mood-canvas">
    <header class="canvas-head">
      <output class="readout">
        <span v-if="currentPoint">{{ time(currentPoint.x) }}</span>
        {{ currentBand ? names.get(currentBand.categoryId) : "自由绘制" }}
      </output>
      <p v-if="stale" class="stale">创作内容已修改，可重新生成。</p>
      <div class="canvas-tools">
        <button type="button" :disabled="disabled || !!stroke || !history.length" @click="undo">撤销</button>
        <button type="button" :disabled="disabled || !!stroke || !draft.curve.length" @click="clearCurve">清空曲线</button>
      </div>
    </header>
    <div ref="plotElement" class="mood-plot">
      <svg ref="svg" :viewBox="`0 0 ${size.width} ${size.height}`" role="group" aria-label="心情画布"
        :aria-describedby="descriptionId" :aria-disabled="disabled" :tabindex="disabled ? -1 : 0"
        @pointerdown="down($event)" @pointermove="move" @pointerup="up" @pointercancel="cancelPointer"
        @lostpointercapture="cancelPointer" @pointerleave="pointer === undefined && (cursor = undefined)"
        @dblclick="addPoint" @keydown="keyboard($event)">
        <desc :id="descriptionId">从左到右绘制。双击曲线添加控制点，拖动或用方向键调整，Delete 删除选中的控制点。用键盘绘制时，方向键移动光标，空格落点，回车完成。</desc>
        <rect v-for="band in bands" :key="band.categoryId" x="0" :y="py(band.high)" :width="frame.right"
          :height="py(band.low) - py(band.high)" class="mood-band" :class="{ 'is-current': band === currentBand }" />
        <path v-for="index in 9" :key="index" :d="`M ${frame.left} ${py((index - 1) / 8)} H ${frame.right}`" class="gridline" />
        <g v-for="tick in tickMarks" :key="tick">
          <path :d="`M ${px(tick)} ${frame.top} V ${frame.bottom}`" class="gridline" />
          <text :x="px(tick)" :y="frame.bottom + 20" :text-anchor="tick === 0 ? 'start' : tick === 1 ? 'end' : 'middle'" class="tick">{{ time(tick) }}</text>
        </g>
        <rect v-if="preview" x="0" :y="py(preview.high)" :width="frame.right" :height="py(preview.low) - py(preview.high)" class="band-preview" />
        <text v-if="!visible.length" class="canvas-hint" :x="frame.left + frame.width / 2" :y="frame.top + frame.height / 2"
          text-anchor="middle">从左向右，画出此刻的心情</text>
        <path v-if="path" :d="path" class="mood-line" />
        <path v-if="currentPoint" :d="`M ${px(currentPoint.x)} ${py(currentPoint.y)} V ${frame.bottom}`" class="time-marker" />
        <circle v-if="cursor" :cx="px(cursor.x)" :cy="py(cursor.y)" r="3" class="cursor" />
        <g v-for="(point, index) in props.draft.curve" v-show="!stroke || moving !== undefined" :key="index"
          role="button" :tabindex="disabled ? -1 : 0" :aria-label="`${time(point.x)} 控制点`" class="point"
          :class="{ 'is-selected': index === selected }" :transform="`translate(${xy(visible[index] ?? point)})`"
          @focus="selected = index; cursor = point" @pointerdown.stop="down($event, index)" @dblclick.stop
          @keydown.stop="keyboard($event, index)">
          <circle r="11" class="point-hit" /><circle r="4" class="point-dot" />
        </g>
      </svg>
      <div v-for="band in bands" :key="band.categoryId" class="band-controls" :style="{ top: py((band.high + band.low) / 2) + 'px' }">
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
    <section ref="libraryElement" class="mood-library" :class="{ 'drop-target': returning }" aria-label="情绪库">
      <div class="library-head">
        <strong>情绪库</strong>
        <div class="canvas-tools">
          <button type="button" :disabled="disabled || !!stroke" @click="openName()">＋ 添加情绪</button>
          <button type="button" :disabled="disabled || !!stroke" :aria-pressed="renameMode"
            @click="renameMode = !renameMode; editingName = undefined; message = renameMode ? '选择一个情绪改名。' : ''">
            {{ renameMode ? "完成改名" : "改名" }}
          </button>
        </div>
      </div>
      <div class="mood-chips">
        <button v-for="category in categories" :key="category.id" type="button" class="mood-chip"
          :disabled="disabled || !!stroke"
          :aria-pressed="renameMode ? undefined : bands.some(band => band.categoryId === category.id)"
          @pointerdown="startDrag($event, category.id)" @pointermove="moveCategory" @pointerup="dropCategory"
          @pointercancel="clearDrag" @lostpointercapture="clearDrag" @click="clickCategory($event, category.id)">
          {{ category.name }}
        </button>
      </div>
      <form v-if="editingName" class="category-form" @submit.prevent="saveName" @keydown.esc.stop="editingName = undefined; message = ''">
        <label :for="nameId">情绪名称</label>
        <input :id="nameId" ref="nameInput" v-model="editingName.text" required maxlength="24" :disabled="disabled" />
        <button type="submit" :disabled="disabled">保存</button>
        <button type="button" :disabled="disabled" @click="editingName = undefined; message = ''">取消</button>
      </form>
      <p role="status">{{ message || (removing ? "拖到这里移出情绪区间" : "拖到画布加入区间，拖回这里移出。") }}</p>
    </section>
  </div>
</template>

<style scoped>
.mood-canvas { display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; overflow: auto; background: #181e2e; }
.canvas-head, .library-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; }
.canvas-head { padding: 10px 12px 2px; }
.canvas-tools, .mood-chips, .category-form { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
.readout { color: var(--mint); font-size: 13px; overflow-wrap: anywhere; }
.readout span, .tick { color: var(--muted); font: 12px "Cascadia Mono", monospace; }
.readout span { margin-right: 6px; }
.stale { color: var(--muted); font-size: 12px; margin: 0; }
.mood-canvas button { font-size: 12px; padding: 3px 7px; }
.mood-plot { position: relative; flex: 1; min-height: 334px; }
.mood-plot svg { position: absolute; inset: 0; width: 100%; height: 100%; cursor: crosshair; touch-action: none; user-select: none; }
.mood-plot svg[aria-disabled="true"] { cursor: default; }
.mood-plot svg:focus-visible { outline: 2px solid var(--mint); outline-offset: -2px; }
.mood-band { fill: #20323e; }
.mood-band.is-current, .band-preview { fill: #27464b; }
.band-preview { stroke: var(--mint); stroke-dasharray: 4 3; }
.gridline, .mood-line, .time-marker { fill: none; vector-effect: non-scaling-stroke; pointer-events: none; }
.gridline { stroke: #334058; }
.tick { fill: #9ea9c0; }
.mood-line { stroke: var(--mint); stroke-width: 2.5; stroke-linecap: round; }
.time-marker { stroke: var(--mint); opacity: .55; stroke-dasharray: 3 4; }
.canvas-hint { fill: #b9c4d6; font-size: 14px; pointer-events: none; }
.cursor { fill: var(--mint); pointer-events: none; }
.point { cursor: grab; }
.point-hit { fill: transparent; }
.point-dot { fill: #181e2e; stroke: var(--mint); stroke-width: 1.5; }
.point:focus-visible .point-dot, .point.is-selected .point-dot { fill: var(--mint); }
.band-controls { position: absolute; left: 5px; display: flex; align-items: center; gap: 2px; transform: translateY(-50%); }
.band-controls .band-label { max-width: 84px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: grab; }
.band-controls .band-remove { padding-inline: 4px; }
.mood-library { padding: 8px 12px 10px; border-top: 1px solid var(--line); background: var(--panel); }
.mood-library.drop-target { background: #243940; }
.library-head { font-size: 13px; }
.mood-chips, .category-form { margin-top: 6px; }
.mood-chip, .band-label { cursor: grab; touch-action: none; user-select: none; }
.mood-chip[aria-pressed="true"] { color: var(--mint); border-color: #547474; }
.mood-library p { margin: 6px 0 0; color: var(--muted); font-size: 12px; }
.category-form input { width: 125px; }
.category-form label { font-size: 12px; }
@media (max-width: 650px) {
  .band-controls .band-label { max-width: 58px; }
}
</style>
