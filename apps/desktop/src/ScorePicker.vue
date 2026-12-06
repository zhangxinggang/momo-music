<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
const props = defineProps<{ items: { name: string; kind: string }[]; modelValue: number }>();
const emit = defineEmits<{ "update:modelValue": [number] }>();
const open = ref(false), query = ref(""), active = ref(0);
const trigger = ref<HTMLButtonElement>(), menu = ref<HTMLElement>(), search = ref<HTMLInputElement>();
const position = ref({});
const results = computed(() => props.items.map((item, id) => ({ ...item, id }))
  .filter(item => item.name.toLowerCase().includes(query.value.trim().toLowerCase())));
function close(focus = false) {
  open.value = false;
  if (focus) trigger.value?.focus();
}
function place() {
  if (!trigger.value) return;
  const rect = trigger.value.getBoundingClientRect();
  const above = innerHeight - rect.bottom < 220 && rect.top > innerHeight - rect.bottom;
  position.value = { left: rect.left + "px", width: rect.width + "px",
    [above ? "bottom" : "top"]: (above ? innerHeight - rect.top : rect.bottom) + 4 + "px" };
}
function outside(event: PointerEvent) {
  const node = event.target as Node;
  if (!trigger.value?.contains(node) && !menu.value?.contains(node)) close();
}
function reveal() {
  nextTick(() => menu.value?.querySelector(".active")?.scrollIntoView({ block: "nearest" }));
}
async function toggle() {
  if (open.value) return close();
  query.value = "";
  active.value = props.modelValue;
  place();
  open.value = true;
  await nextTick();
  search.value?.focus();
  reveal();
}
function step(by: number) {
  active.value = Math.max(0, Math.min(results.value.length - 1, active.value + by));
  reveal();
}
function choose(id?: number) {
  if (id === undefined) return;
  emit("update:modelValue", id);
  close(true);
}
function listeners(add: boolean) {
  const method = add ? "addEventListener" : "removeEventListener";
  window[method]("pointerdown", outside as EventListener);
  window[method]("resize", place);
  window[method]("scroll", place, true);
}
watch(open, listeners);
onBeforeUnmount(() => listeners(false));
</script>
<template>
  <button class="picker-trigger" type="button" ref="trigger" aria-label="选择手弹曲谱"
    aria-haspopup="listbox" :aria-expanded="open" @click="toggle" @keydown.down.prevent="toggle">
    {{ items[modelValue]?.name }}
  </button>
  <Teleport to="body">
    <div v-if="open" class="picker-menu" ref="menu" :style="position"
      @focusout="$event.relatedTarget !== trigger && !menu?.contains($event.relatedTarget as Node) && close()">
      <input ref="search" v-model="query" placeholder="搜索曲目" aria-label="搜索曲目"
        role="combobox" aria-expanded="true" aria-controls="score-options"
        :aria-activedescendant="results[active] && 'score-option-' + results[active].id"
        @input="active = 0; reveal()" @keydown.down.prevent="step(1)" @keydown.up.prevent="step(-1)"
        @keydown.enter.prevent="!$event.isComposing && choose(results[active]?.id)" @keydown.esc.prevent="close(true)" />
      <div role="listbox" id="score-options" aria-label="曲目">
        <div v-for="(item,i) in results" :id="'score-option-' + item.id" :key="item.id"
          role="option" :aria-selected="item.id === modelValue" :class="{active:i === active}"
          @pointerdown.prevent @click="choose(item.id)">
          <span>{{ item.name }}</span><small>{{ item.kind }}</small>
        </div>
        <p v-if="!results.length">没有匹配的曲目</p>
      </div>
    </div>
  </Teleport>
</template>
<style scoped>
.picker-trigger { width:min(38vw,220px); height:30px; text-align:left; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.picker-menu { position:fixed; z-index:40; background:var(--panel); border:1px solid var(--line); padding:5px; border-radius:7px; box-shadow:0 6px 18px #0005; }
input { width:100%; height:26px; padding:3px 8px; }
input:focus-visible { outline-offset:-1px; }
[role=listbox] { max-height:min(168px,30vh); overflow:auto; margin-top:4px; }
[role=option] { display:flex; align-items:center; justify-content:space-between; gap:6px; padding:5px 7px; cursor:pointer; border-radius:3px; }
[role=option]:hover,.active { background:#354251; }
[aria-selected=true] { color:var(--mint); }
small,p { color:var(--muted); font-size:12px; }
small { flex:none; }
p { padding:6px; }
</style>
