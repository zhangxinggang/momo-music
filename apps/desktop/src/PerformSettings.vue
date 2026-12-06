<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import type { InstrumentId } from "@momo/audio-engine";
import InstrumentPicker from "./InstrumentPicker.vue";
const props = defineProps<{
  instrument: InstrumentId;
  loading?: InstrumentId;
  error: string;
}>();
const choosing = ref(false);

const labels = defineModel<boolean>("labels", { required: true });
const names = defineModel<boolean>("names", { required: true });
const emit = defineEmits<{
  importMidi: [file: File];
  chooseInstrument: [id: InstrumentId];
}>();
const menu = ref<HTMLDetailsElement>();
const trigger = ref<HTMLElement>();
const picker = ref<HTMLInputElement>();

function dismiss(event: Event) {
  if (menu.value?.open && !menu.value.contains(event.target as Node))
    menu.value.open = false;
}
function close() {
  if (!menu.value) return;
  menu.value.open = false;
  trigger.value?.focus();
}
function chooseFile() {
  close();
  picker.value?.click();
}
function importSelected() {
  const input = picker.value;
  if (!input?.files?.length) return;
  emit("importMidi", input.files[0]);
  input.value = "";
}
onMounted(() => {
  document.addEventListener("pointerdown", dismiss);
  document.addEventListener("focusin", dismiss);
});
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", dismiss);
  document.removeEventListener("focusin", dismiss);
});
</script>
<template>
  <details
    ref="menu"
    class="perform-settings"
    @keydown.esc.stop="close"
    @toggle="!menu?.open && (choosing = false)"
  >
    <summary ref="trigger" aria-label="演奏设置" title="演奏设置">
      <svg
        viewBox="0 0 24 24"
        width="20"
        height="20"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path
          d="m9.5 3 .6-1h3.8l.6 2.5 1.6.9 2.5-.7 1.9 3.3-1.8 1.8v2l1.8 1.8-1.9 3.3-2.5-.7-1.6.9-.6 2.5h-3.8l-.6-2.5-1.6-.9-2.5.7-1.9-3.3 1.8-1.8v-2L3.5 8l1.9-3.3 2.5.7 1.6-.9z"
          transform="translate(0 1)"
        />
        <circle cx="12" cy="12" r="3.2" />
      </svg>
    </summary>
    <div class="settings-list" :class="{ expanded: choosing }">
      <InstrumentPicker :model-value="props.instrument" v-model:expanded="choosing"
        :loading="props.loading" :error="props.error" @update:model-value="emit('chooseInstrument', $event)" />
      <label>按键提示<input type="checkbox" v-model="labels" /></label>
      <label>音名<input type="checkbox" v-model="names" /></label>
      <small v-if="labels">Shift + 对应按键弹奏黑键</small>
      <button type="button" @click="chooseFile">导入 MIDI…</button>
    </div>
  </details>
  <input
    ref="picker"
    type="file"
    accept=".mid,.midi"
    hidden
    @change="importSelected"
  />
</template>
<style scoped>
.perform-settings {
  position: relative;
}
summary {
  display: grid;
  place-items: center;
  width: 38px;
  height: 36px;
  border: 1px solid var(--line);
  border-radius: 7px;
  cursor: pointer;
  color: var(--ink);
  background: var(--panel);
  list-style: none;
}
summary::-webkit-details-marker {
  display: none;
}
summary:hover,
details[open] summary {
  color: var(--mint);
  border-color: #508380;
}
summary:focus-visible {
  outline: 2px solid var(--mint);
  outline-offset: 2px;
}
.settings-list {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: 3;
  width: 210px;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--panel);
  box-shadow: 0 10px 28px #090c1880;
}
label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px;
  cursor: pointer;
}
small {
  display: block;
  margin: 0 8px 8px;
}
.settings-list button {
  width: 100%;
  text-align: left;
}
.settings-list.expanded {
  width: min(780px, calc(100vw - 48px));
  max-height: min(64vh, 580px);
  overflow-y: auto;
  overscroll-behavior: contain;
}
</style>
