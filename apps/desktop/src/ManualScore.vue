<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import "@vexflow-fonts/bravura/index.css";
import {
  indexAt,
  layoutManualScore,
  type readManualScore,
} from "./manual-notation";
const props = defineProps<{
  entries: ReturnType<typeof readManualScore>;
  time: number | null;
  showKeys: boolean;
  title: string;
  showLyrics: boolean;
  units?: {at:number;text:string}[];
  plainText?: string;
  fitHeight?: boolean;
  lyrics: { at: number; text: string }[];
}>();
const emit = defineEmits<{ audition: [pitch: number]; stop: [] }>();
const sheet = computed(() => layoutManualScore(props.entries));
const viewport = ref<HTMLElement>();
const width = ref(800),
  left = ref(0),
  cursor = ref(0);
const current = computed(() => sheet.value.events[cursor.value]);
const height = computed(
  () => sheet.value.bottom - sheet.value.top + (props.showKeys ? 25 : 6),
);
const visible = computed(() => {
  const events = sheet.value.events;
  const first = indexAt(events, left.value - width.value / 2 - 120, "x");
  const last = indexAt(events, left.value + width.value / 2 + 120, "x");
  return events.slice(first, last + 1);
});
let observer: ResizeObserver;
const completed = ref(false);
const nextNote = computed(() => {
  let i = cursor.value;
  if (props.time !== null ? current.value && props.time >= current.value.at : completed.value) i++;
  while (i < sheet.value.events.length) {
    const keys = sheet.value.events[i].keys;
    if (props.time === null ? keys.some(k => k.code) : keys.length) break;
    i++;
  }
  return i;
});
const lyricTime = computed(() => props.time ?? current.value?.at ?? 0);
const lyricIndex = computed(() => {
  return props.lyrics.length && lyricTime.value >= props.lyrics[0].at ? indexAt(props.lyrics, lyricTime.value, "at") : -1;
});
const lyricRows = computed(() => [-1, 0, 1].map(offset => ({
  offset, text: props.lyrics[lyricIndex.value + offset]?.text ?? "",
})));
const currentUnits = computed(() => {
  const line=props.lyrics[lyricIndex.value]; if(!line || !props.units) return [];
  const end=props.lyrics[lyricIndex.value+1]?.at ?? Infinity;
  return props.units.filter(u=>u.at>=line.at && u.at<end);
});
const chord = new Set<number>();
function center(i: number) {
  cursor.value = i;
  const paper = viewport.value;
  if (paper && current.value) {
    paper.scrollLeft = current.value.x;
    left.value = paper.scrollLeft;
  }
}
function resetPractice() {
  chord.clear();
  completed.value = false;
}
function match(pitch: number) {
  const events = sheet.value.events;
  let i = cursor.value + (completed.value ? 1 : 0);
  while (i < events.length && !events[i].keys.some(k => k.code)) i++;
  const keys = events[i]?.keys.filter(k => k.code);
  if (!keys?.some((k) => k.pitch === pitch)) return false;
  if (i !== cursor.value) {
    resetPractice();
    center(i);
  } else if (left.value !== events[i].x) center(i);
  chord.add(pitch);
  completed.value = keys.every((k) => chord.has(k.pitch));
  if (completed.value) chord.clear();
  return true;
}
function playbackStart() {
  if (
    cursor.value === 0 ||
    (completed.value && cursor.value === sheet.value.events.length - 1)
  )
    return 0;
  return current.value?.at ?? 0;
}
defineExpose({ match, playbackStart });
function audition(i: number) {
  const event = sheet.value.events[i];
  if (!event?.keys.length) return;
  emit("stop");
  resetPractice();
  center(i);
  completed.value = true;
  event.keys.forEach((k) => emit("audition", k.pitch));
}
function browse(offset: number) {
  const events = sheet.value.events;
  if (!events.length) return;
  emit("stop");
  resetPractice();
  let i = indexAt(events, offset, "x");
  if (events[i + 1] && offset - events[i].x > events[i + 1].x - offset) i++;
  cursor.value = i;
}
let drag: { id: number; start: number; left: number } | undefined;
let moved = false;
function down(e: PointerEvent) {
  if (e.button !== 0 || !viewport.value) return;
  drag = { id: e.pointerId, start: e.clientX, left: viewport.value.scrollLeft };
  moved = false;
}
function move(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId || !viewport.value) return;
  const delta = e.clientX - drag.start;
  if (!moved && Math.abs(delta) < 4) return;
  if (!moved) viewport.value.setPointerCapture(e.pointerId);
  moved = true;
  viewport.value.scrollLeft = drag.left - delta;
  left.value = viewport.value.scrollLeft;
  browse(left.value);
}
function wheel(e: WheelEvent) {
  if (!viewport.value || e.ctrlKey) return;
  e.preventDefault();
  viewport.value.scrollLeft +=
    (e.deltaX || e.deltaY) * (e.deltaMode === 1 ? 16 : 1);
  left.value = viewport.value.scrollLeft;
  browse(left.value);
}
function step(delta: number) {
  emit("stop");
  resetPractice();
  center(
    Math.min(sheet.value.events.length - 1, Math.max(0, cursor.value + delta)),
  );
}
watch(
  () => props.entries,
  async () => {
    resetPractice();
    await nextTick();
    center(0);
  },
);
watch(
  () => props.time,
  (time) => {
    if (time === null) return;
    const i = indexAt(sheet.value.events, time, "at");
    if (i !== cursor.value || left.value !== current.value?.x) center(i);
    completed.value = true;
  },
);
onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    width.value = entry.contentRect.width;
  });
  observer.observe(viewport.value!);
});
onBeforeUnmount(() => observer?.disconnect());
</script>
<template>
  <div class="score-paper">
    <div
      ref="viewport"
      class="score-viewport"
      role="region"
      :aria-label="title + '，左右拖动或使用方向键移谱'"
      tabindex="0"
      @pointerdown="down"
      @pointermove="move"
      @pointerup="drag = undefined"
      @pointercancel="drag = undefined"
      @pointerleave="!moved && (drag = undefined)"
      @wheel="wheel"
      @scroll="left = viewport?.scrollLeft ?? 0"
      @keydown.left.prevent="step(-1)"
      @keydown.right.prevent="step(1)"
      @keydown.enter.self.prevent="audition(cursor)"
    >
      <div :style="{ width: width + sheet.length + 'px' }">
        <svg
          class="music-system"
          :viewBox="`0 ${sheet.top} ${width} ${height}`"
          :width="width"
          :height="height"
          :preserveAspectRatio="fitHeight ? 'none' : undefined"
          role="group"
          :aria-label="title"
        >
          <g class="staff-lines">
            <line
              v-for="i in 5"
              :key="i"
              x1="0"
              :x2="width"
              :y1="22 + (i - 1) * 9"
              :y2="22 + (i - 1) * 9"
            />
          </g>
          <g
            v-for="ev in visible"
            :key="ev.index"
            :transform="`translate(${width / 2 + ev.x - left} 0)`"
            :class="{
              'score-note': ev.keys.length,
              upcoming: nextNote === ev.index,
              sounding: cursor === ev.index,
            }"
            :role="ev.keys.length ? 'button' : undefined"
            :aria-label="
              ev.keys.length
                ? '试听 ' + ev.keys.map((k) => k.name).join('、')
                : ev.label
            "
            @click="!moved && audition(ev.index)"
          >
            <rect
              class="note-hit"
              :x="-ev.space / 2"
              :y="sheet.top"
              :width="ev.space"
              :height="height"
            />
            <g v-for="n in ev.heads" :key="n.pitch">
              <line
                v-for="y in n.ledger"
                :key="y"
                class="ledger"
                :x1="n.dx - 9"
                :x2="n.dx + 9"
                :y1="y"
                :y2="y"
              />
              <text
                v-if="n.sharp || n.natural"
                class="accidental"
                :x="n.dx - 15"
                :y="n.y"
              >
                {{ n.sharp ? "\uE262" : "\uE261" }}
              </text>
              <ellipse
                :cx="n.dx"
                :cy="n.y"
                rx="6"
                ry="4.3"
                :transform="`rotate(-19 ${n.dx} ${n.y})`"
              />
            </g>
            <text v-if="!ev.keys.length" class="score-mark" y="14">
              {{ ev.label }}
            </text>
            <text v-else-if="showKeys" class="key-guide" :y="sheet.bottom + 14">
              {{ ev.label }}
            </text>
          </g>
          <g class="clefs" aria-hidden="true">
            <rect x="0" :y="sheet.top" width="46" :height="height" />
            <text x="10" y="49">&#xE050;</text>
          </g>
        </svg>
      </div>
    </div>
    <div class="score-playhead" aria-hidden="true"></div>
  </div>
  <div v-if="showLyrics" class="score-lyrics">
    <div v-if="lyrics.length" class="lyrics-window lyrics-lines" role="region" aria-label="随谱歌词">
      <p v-for="row in lyricRows" :key="row.offset" :class="{ current: row.offset === 0 }"
        ><template v-if="row.offset === 0 && currentUnits.length"><span v-for="(unit,i) in currentUnits" :key="i" :style="{color: unit.at <= lyricTime ? 'var(--mint)' : '#e8edf6'}">{{unit.text}}</span></template><template v-else>{{ row.text }}</template></p>
    </div>
    <div v-else class="lyrics-empty">
      <pre v-if="plainText" style="white-space:pre-wrap;max-height:6rem;overflow:auto">{{ plainText }}</pre><span v-else>此版本暂无歌词</span>
    </div>
  </div>
</template>
<style scoped>
.score-paper {
  position: relative;
  overflow: hidden;
  background: #f6f4ec;
  color: #273432;
  border-radius: 7px;
  border: 1px solid #c7cfc6;
  padding: 9px 0 6px;
}
.score-viewport {
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  touch-action: pan-y;
  cursor: grab;
  user-select: none;
}
.score-viewport::-webkit-scrollbar {
  display: none;
}
.score-viewport:active {
  cursor: grabbing;
}
.score-viewport:focus-visible {
  outline: 2px solid #288778;
  outline-offset: -2px;
}
.music-system {
  position: sticky;
  left: 0;
  display: block;
  fill: currentColor;
}
.staff-lines {
  stroke: #9ea9a0;
  stroke-width: 0.85;
}
.clefs {
  pointer-events: none;
}
.clefs rect {
  fill: #f6f4ec;
}
.clefs text,
.accidental {
  font: 36px Bravura;
}
.ledger {
  stroke: currentColor;
  stroke-width: 1.3;
}
.note-hit {
  fill: transparent;
}
.score-note {
  cursor: pointer;
  fill: currentColor;
}
.score-note:hover,
.score-note.sounding {
  color: #087b71;
}
.score-note:hover .note-hit {
  fill: #18877a13;
}
.key-guide,
.score-mark {
  text-anchor: middle;
  font:
    600 12px Consolas,
    "Microsoft YaHei UI",
    monospace;
}
.score-playhead {
  pointer-events: none;
  position: absolute;
  left: 50%;
  inset-block: 0;
  width: 1px;
  background: #19867945;
}
.score-playhead::before {
  content: "";
  position: absolute;
  left: -4px;
  border-left: 4.5px solid transparent;
  border-right: 4.5px solid transparent;
  border-top: 6px solid #177c73;
}
.score-note.upcoming .note-hit { fill: #31ae9960; }
.score-lyrics {
  flex: 1;
  display: grid;
  align-items: stretch;
  min-height: 0;
}
.lyrics-window {
  display: grid;
  grid-template-rows: 1fr auto 1fr;
  align-items: center;
  justify-items: center;
  gap: clamp(8px, 1.5vh, 16px);
  min-height: 7.5rem;
  padding: 10px clamp(12px, 4vw, 42px);
  color: var(--muted);
  text-align: center;
}
.lyrics-lines p { margin: 0; max-width: 55ch; font-size: clamp(13px, 1.5vw, 16px); line-height: 1.45; overflow-wrap: anywhere; }
.lyrics-lines p:first-child { align-self: end; }
.lyrics-lines p:last-child { align-self: start; }
.lyrics-lines .current {
  font-size: clamp(19px, 2.45vw, 30px);
  font-weight: 680;
  color: #e8edf6;
}
.lyrics-empty {
  grid-column: 1 / -1;
  min-height: 58px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-size: 13px;
  color: var(--muted);
}
</style>
