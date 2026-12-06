<script setup lang="ts">
import { computed, useId } from "vue";
import { instruments, type InstrumentId } from "@momo/audio-engine";

const props = defineProps<{ modelValue: InstrumentId; loading?: InstrumentId; error?: string; disabled?: boolean }>();
const emit = defineEmits<{ "update:modelValue": [InstrumentId] }>();
const expanded = defineModel<boolean>("expanded", { default: false });
const optionsId = useId();
const name = computed(() => instruments.find(item => item.id === props.modelValue)?.name);
</script>

<template>
  <div class="instrument-picker">
    <button class="instrument-toggle" type="button" :aria-expanded="expanded" :aria-controls="optionsId"
      :disabled="disabled" @click="expanded = !expanded">
      <span>乐器</span><span>{{ name }} {{ expanded ? "▴" : "▾" }}</span>
    </button>
    <div v-show="expanded" :id="optionsId" class="instrument-options" role="group" aria-label="选择乐器">
      <button v-for="item in instruments" :key="item.id" class="timbre" type="button"
        :aria-pressed="modelValue === item.id" :disabled="disabled"
        @click="emit('update:modelValue', item.id)">
        <strong>{{ item.name }}</strong>
        <small>{{ item.id === loading ? "载入中…" : item.english }}</small>
      </button>
    </div>
    <small v-if="error" class="instrument-error" role="alert">{{ error }}</small>
  </div>
</template>

<style scoped>
.instrument-toggle {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.instrument-toggle span:last-child { color: var(--mint); }
.instrument-options {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(127px, 100%), 1fr));
  gap: 6px;
  padding: 10px 0;
}
.timbre { min-height: 49px; padding: 8px 10px; text-align: left; }
.timbre strong, small { display: block; line-height: 1.3; }
.timbre small { margin-top: 3px; font-size: 11px; font-weight: 400; }
.timbre[aria-pressed="true"] { border-color: var(--mint); background: #224445; color: #acf6ef; }
.instrument-error { margin: 8px 0; }
</style>
