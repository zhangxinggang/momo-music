<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from "vue";
import { Leafer, Path, Rect } from "leafer";
import {
  clamp,
  uid,
  type Work,
  type Point,
  type Stroke,
  type Note,
  noteName,
} from "@momo/music-core";

const props = defineProps<{
  work: Work;
  track: string;
  beat: number;
  mode: "draw" | "move";
  disabled: boolean;
}>();
const emit = defineEmits<{
  stroke: [Stroke];
  move: [string, number, number];
  note: [string, number, number];
  audition: [string[]];
}>();
const captions = computed(() => {
  const notes = new Map(props.work.notes.map((n) => [n.id, n]));
  return props.work.words.flatMap((word) => {
    const first = notes.get(word.notes[0]);
    if (!first || first.track !== props.track) return [];
    return [
      {
        ...word,
        beat: first.beat,
        active: word.notes.some((id) => {
          const n = notes.get(id);
          return !!n && n.beat <= props.beat && n.beat + n.length > props.beat;
        }),
      },
    ];
  });
});
const viewport = ref<HTMLDivElement>(),
  stage = ref<HTMLDivElement>();
const zoom = ref(1);
const viewWidth = ref(1),
  viewHeight = ref(1);
// A viewport-sized surface translates absolute musical coordinates into pixels.
const origin = ref(0),
  highest = ref(96);
const beatWidth = computed(() => (viewWidth.value * zoom.value) / 16);
const pitchRange = computed(() => 60 / zoom.value);
const endBeat = computed(
  () => origin.value + viewWidth.value / beatWidth.value,
);
const firstBar = computed(() => Math.floor(origin.value / 4));
const barCount = computed(
  () => Math.ceil((endBeat.value - origin.value) / 4) + 1,
);
const visibleCaptions = computed(() =>
  captions.value.filter(
    (c) => c.beat >= origin.value && c.beat <= endBeat.value,
  ),
);
const dragging = ref(false);
let pan: { x: number; y: number; beat: number; pitch: number } | undefined;
let edgeFrame = 0,
  edgeTime = 0,
  lastPointer: PointerEvent | undefined;
let shiftBeat = 0,
  shiftPitch = 0;

let scene: Leafer | undefined, observer: ResizeObserver;
let width = 1,
  height = 1,
  pointer = -1;
let path: Point[] = [],
  anchor: Point | undefined,
  target = "",
  kind: "curve" | "note" = "curve";
const x = (beat: number) => (beat - origin.value) * beatWidth.value;
const y = (pitch: number) =>
  ((highest.value - pitch) / pitchRange.value) * height;
function lowerBound(points: Point[], beat: number) {
  let lo = 0,
    hi = points.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (points[mid].beat < beat) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
function draw() {
  if (!scene) return;
  scene.clear();
  for (let b = Math.ceil(origin.value); b <= endBeat.value; b++)
    scene.add(
      new Rect({
        x: x(b),
        width: b % 4 === 0 ? 1.4 : 0.7,
        height,
        fill: b % 4 === 0 ? "#364568" : "#1e2943",
      }),
    );
  for (let p = 36; p <= 96; p += 3)
    scene.add(
      new Rect({
        y: y(p),
        height: 0.7,
        width,
        fill: p % 12 === 0 ? "#453d70" : "#212c47",
      }),
    );
  function line(
    points: Point[],
    color: string,
    opacity: number,
    db = 0,
    dp = 0,
  ) {
    if (
      points.length < 2 ||
      points[0].beat + db > endBeat.value ||
      points.at(-1)!.beat + db < origin.value
    )
      return;
    const first = Math.max(0, lowerBound(points, origin.value - db) - 1);
    const last = Math.min(
      points.length,
      lowerBound(points, endBeat.value - db) + 1,
    );
    scene!.add(
      new Path({
        path: points
          .slice(first, last)
          .map(
            (p, i) =>
              (i ? "L" : "M") +
              x(p.beat + db).toFixed(2) +
              " " +
              y(p.pitch + dp).toFixed(2),
          )
          .join(" "),
        stroke: color,
        strokeWidth: 2.7,
        shadow: { x: 0, y: 0, blur: 7, color: "#57f1dc4d" },
        opacity,
      }),
    );
  }
  for (const t of props.work.tracks) {
    for (const c of t.curves)
      line(
        c.points,
        t.color,
        t.id === props.track ? 0.95 : 0.52,
        c.id === target ? shiftBeat : 0,
        c.id === target ? shiftPitch : 0,
      );
    for (const n of props.work.notes.filter((n) => {
      const start = n.beat + (n.id === target ? shiftBeat : 0);
      return (
        n.track === t.id &&
        start <= endBeat.value &&
        start + n.length >= origin.value
      );
    }))
      scene.add(
        new Rect({
          x: x(n.beat + (n.id === target ? shiftBeat : 0)),
          y: y(n.pitch + (n.id === target ? shiftPitch : 0)) - 3,
          width: Math.max(3, n.length * beatWidth.value - 2),
          height: 7,
          cornerRadius: 2,
          fill: t.color,
          opacity: t.muted ? 0.25 : 0.85,
        }),
      );
  }
  line(
    path,
    props.work.tracks.find((t) => t.id === props.track)?.color || "#fff",
    1,
  );
}
function point(e: PointerEvent): Point {
  const r = viewport.value!.getBoundingClientRect();
  return {
    beat: Math.max(
      0,
      origin.value + clamp(e.clientX - r.left, 0, r.width) / beatWidth.value,
    ),
    pitch: clamp(
      highest.value - ((e.clientY - r.top) / r.height) * pitchRange.value,
      36,
      96,
    ),
  };
}
function hit(p: Point) {
  const track = props.work.tracks.find((t) => t.id === props.track)!;
  const n = props.work.notes.findLast(
    (n: Note) =>
      n.track === track.id &&
      p.beat >= n.beat &&
      p.beat <= n.beat + n.length &&
      Math.abs(y(n.pitch) - y(p.pitch)) < 9,
  );
  if (n) return { id: n.id, kind: "note" as const };
  const c = track.curves.findLast((c) =>
    c.points.some((v, i) => {
      const next = c.points[i + 1] ?? v,
        dx = (next.beat - v.beat) * beatWidth.value,
        dy = y(next.pitch) - y(v.pitch);
      const px = (p.beat - v.beat) * beatWidth.value,
        py = y(p.pitch) - y(v.pitch);
      const f = clamp((dx * px + dy * py) / (dx * dx + dy * dy || 1), 0, 1);
      return Math.hypot(px - f * dx, py - f * dy) < 12;
    }),
  );
  return c ? { id: c.id, kind: "curve" as const } : undefined;
}
function down(e: PointerEvent) {
  if (props.disabled || pointer !== -1 || (e.button !== 0 && e.button !== 1))
    return;
  const p = point(e);
  const view = viewport.value!;
  if (props.mode === "move" || e.button === 1) {
    const h = e.button === 1 ? undefined : hit(p);
    if (h) {
      target = h.id;
      kind = h.kind;
    } else
      pan = {
        x: e.clientX,
        y: e.clientY,
        beat: origin.value,
        pitch: highest.value,
      };
  } else {
    path = [p];
  }
  anchor = p;
  pointer = e.pointerId;
  dragging.value = true;
  e.preventDefault();
  view.setPointerCapture(pointer);
}
function previewMove(p: Point) {
  const track = props.work.tracks.find((t) => t.id === props.track);
  const note = props.work.notes.find((n) => n.id === target);
  const curve = track?.curves.find((c) => c.id === target);
  const points = note
    ? [note, { beat: note.beat + note.length, pitch: note.pitch }]
    : curve?.points;
  if (!anchor || !points?.length) return;
  const pitches = points.map((pt) => pt.pitch);
  shiftBeat = Math.max(
    Math.round((p.beat - anchor.beat) * 16) / 16,
    -points[0].beat,
  );
  shiftPitch = clamp(
    Math.round(p.pitch - anchor.pitch),
    36 - Math.min(...pitches),
    96 - Math.max(...pitches),
  );
}
function updateGesture(e: PointerEvent) {
  if (target) {
    previewMove(point(e));
    draw();
    return;
  }
  const p = point(e),
    last = path.at(-1)!;
  if (p.beat > last.beat + 0.012) {
    path.push(p);
    draw();
  }
}
function edgeVelocity(e: PointerEvent) {
  const r = viewport.value!.getBoundingClientRect();
  const edge = Math.min(42, r.width / 8);
  if (e.clientX > r.right - edge)
    return clamp((e.clientX - r.right + edge) / edge, 0, 1);
  if (e.clientX < r.left + edge && origin.value > 0)
    return -clamp((r.left + edge - e.clientX) / edge, 0, 1);
  return 0;
}
function advanceEdge(now: number) {
  edgeFrame = 0;
  if (!lastPointer || !anchor || pan || props.disabled) return;
  const speed = edgeVelocity(lastPointer);
  if (!speed) return;
  const elapsed = edgeTime ? Math.min(50, now - edgeTime) : 16;
  edgeTime = now;
  origin.value = Math.max(
    0,
    origin.value + (speed * elapsed * 0.52) / beatWidth.value,
  );
  updateGesture(lastPointer);
  edgeFrame = requestAnimationFrame(advanceEdge);
}
function move(e: PointerEvent) {
  if (e.pointerId !== pointer || !anchor || props.disabled) return;
  if (pan) {
    origin.value = Math.max(
      0,
      pan.beat + (pan.x - e.clientX) / beatWidth.value,
    );
    highest.value = clamp(
      pan.pitch + ((e.clientY - pan.y) * pitchRange.value) / height,
      36 + pitchRange.value,
      96,
    );
    return;
  }
  lastPointer = e;
  updateGesture(e);
  if (!edgeFrame && edgeVelocity(e)) {
    edgeTime = 0;
    edgeFrame = requestAnimationFrame(advanceEdge);
  }
}
function zoomBy(steps: number, x = 0.5, y = 0.5) {
  if (pointer !== -1) return;
  const next = clamp(zoom.value * 1.25 ** steps, 1, 4);
  if (next === zoom.value) return;
  const beat = origin.value + x * 16 / zoom.value;
  const pitch = highest.value - y * pitchRange.value;
  zoom.value = next;
  origin.value = Math.max(0, beat - x * 16 / next);
  highest.value = clamp(pitch + y * pitchRange.value, 36 + pitchRange.value, 96);
}
defineExpose({ zoomBy });
function wheel(e: WheelEvent) {
  if (pointer !== -1) return;
  e.preventDefault();
  if (e.ctrlKey) {
    const rect = viewport.value!.getBoundingClientRect();
    if (e.deltaY) zoomBy(-Math.sign(e.deltaY), (e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height);
    return;
  }
  const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? width : 1;
  origin.value = Math.max(
    0,
    origin.value + ((e.deltaX || e.deltaY) * scale) / beatWidth.value,
  );
}
function reset() {
  cancelAnimationFrame(edgeFrame);
  edgeFrame = 0;
  lastPointer = undefined;
  pointer = -1;
  path = [];
  anchor = undefined;
  target = "";
  pan = undefined;
  dragging.value = false;
  shiftBeat = shiftPitch = 0;
  draw();
}
function finish(e: PointerEvent) {
  if (e.pointerId !== pointer || !anchor) return;
  if (!props.disabled) {
    const p = point(e);
    if (path.length) {
      if (p.beat > (path.at(-1)?.beat ?? 0)) path.push(p);
      if (path.length >= 2) emit("stroke", { id: uid(), points: path });
    } else if (target) {
      previewMove(p);
      if (shiftBeat || shiftPitch) {
        if (kind === "note") emit("note", target, shiftBeat, shiftPitch);
        else emit("move", target, shiftBeat, shiftPitch);
      }
    }
  }
  reset();
}
onMounted(() => {
  scene = new Leafer({ view: stage.value!, width: 1, height: 1 });
  observer = new ResizeObserver(() => {
    const view = viewport.value!;
    if (!view.clientWidth || !view.clientHeight) return;
    viewWidth.value = width = view.clientWidth;
    viewHeight.value = height = view.clientHeight;
    scene?.resize({ width, height });
    draw();
  });
  observer.observe(viewport.value!);
});
watch([origin, highest, beatWidth, pitchRange], draw, { flush: "post" });
watch(
  () => props.work.id,
  () => {
    reset();
    zoom.value = 1;
    origin.value = 0;
    highest.value = 96;
  },
);
watch(() => [props.work, props.track], draw, { deep: true });
watch(() => [props.mode, props.track, props.disabled], reset);
onBeforeUnmount(() => {
  cancelAnimationFrame(edgeFrame);
  observer?.disconnect();
  scene?.destroy();
});
</script>
<template>
  <div class="roll-shell">
    <div class="roll-ruler">
      <div class="ruler" :style="{ left: x(firstBar * 4) + 'px' }">
        <span
          v-for="i in barCount"
          :key="firstBar + i"
          :style="{ width: beatWidth * 4 + 'px' }"
          >{{ String(firstBar + i).padStart(2, "0") }}</span
        >
      </div>
    </div>
    <div class="pitch-axis">
      <span
        v-for="p in [96, 84, 72, 60, 48, 36]"
        :key="p"
        :style="{
          top: clamp(y(p), -16, viewHeight + 16) + 'px',
          transform:
            p === 96
              ? 'none'
              : p === 36
                ? 'translateY(-100%)'
                : 'translateY(-50%)',
        }"
        >{{ noteName(p) }}</span
      >
    </div>
    <div
      ref="viewport"
      class="roll-scroll"
      :class="[mode, { dragging }]"
      @wheel="wheel"
      @pointerdown="down"
      @pointermove="move"
      @pointerup="finish"
      @pointercancel="reset"
      @lostpointercapture="reset"
    >
      <div class="plot">
        <div ref="stage" class="leafer-stage"></div>
        <div
          v-if="!work.tracks.some((t) => t.curves.length)"
          class="canvas-hint"
        >
          {{
            mode === "move" ? "拖动空白处平移画布" : "从左向右画出旋律的起伏"
          }}
        </div>
        <div
          v-if="beat >= origin && beat <= endBeat"
          class="playhead"
          :style="{ left: x(beat) + 'px' }"
        ></div>
      </div>
    </div>
    <div v-if="captions.length" class="caption-lane">
      <button
        v-for="w in visibleCaptions"
        :key="w.notes[0]"
        :class="{ sel: w.active }"
        :style="{ left: x(w.beat) + 'px' }"
        :disabled="disabled"
        :title="w.text"
        @click="emit('audition', w.notes)"
      >
        {{ w.text }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.roll-scroll { background:linear-gradient(130deg,#0b1423,#120f26); }
.roll-ruler, .pitch-axis { background:#11172a; color:#99acca; }
.playhead { background:#fc79be; box-shadow:0 0 8px #fc79be88; }
.canvas-hint { background:#11172ae6; border:1px solid #303d59; color:#edf4ff; }
</style>
