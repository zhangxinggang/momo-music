<!--
  Copyright 2025 cwandev. SPDX-License-Identifier: Apache-2.0
  Text-only adaptation of AI Elements Vue PromptInput, PromptInputTextarea, and PromptInputSubmit.
  Source: https://github.com/vuepont/ai-elements-vue/tree/ef595379fb6678c36dec9a453e8e3302a295a52b/packages/elements/src/prompt-input
  See static/licenses/AI-Elements-Vue.txt for the full license text.
-->
<script setup lang="ts">
import { computed, ref } from "vue";

const textInput = defineModel<string>({ required: true });
const props = defineProps<{
  inputId: string;
  label: string;
  placeholder: string;
  submitLabel: string;
  disabled: boolean;
  generating: boolean;
  canStop: boolean;
  allowEmpty?: boolean;
}>();
const emit = defineEmits<{ submit: [text: string]; stop: [] }>();
const isComposing = ref(false);
const submitDisabled = computed(() => props.disabled || (!props.allowEmpty && !textInput.value.trim()));

function handleKeyDown(event: KeyboardEvent) {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing || isComposing.value) return;
  event.preventDefault();
  const textarea = event.currentTarget as HTMLTextAreaElement;
  if (!submitDisabled.value) textarea.form?.requestSubmit();
}

function submitForm() {
  if (!submitDisabled.value) emit("submit", textInput.value);
}
</script>

<template>
  <form class="prompt-input" @submit.prevent="submitForm">
    <slot name="leading" />
    <div class="prompt-input-group">
      <label class="prompt-input-label" :for="inputId">{{ label }}</label>
      <textarea :id="inputId" v-model="textInput" class="prompt-input-textarea"
        name="message" rows="2" :placeholder="placeholder" :disabled="disabled"
        @keydown="handleKeyDown" @compositionstart="isComposing = true" @compositionend="isComposing = false" />
      <slot name="feedback" />
      <div class="prompt-input-footer">
        <slot name="footer" />
        <button v-if="generating" type="button" class="prompt-input-action prompt-input-stop"
          :disabled="!canStop" @click="emit('stop')">
          <span class="prompt-input-stop-icon" aria-hidden="true"></span> 停止生成
        </button>
        <button v-else type="submit" class="cta prompt-input-action" :disabled="submitDisabled">
          {{ submitLabel }} <span class="prompt-input-return" aria-hidden="true">↵</span>
        </button>
      </div>
    </div>
  </form>
</template>

<style scoped>
.prompt-input {
  display: grid;
  gap: 10px;
  min-width: 0;
  padding: 12px;
  border-top: 1px solid var(--line);
  background: var(--panel);
}
.prompt-input-group {
  display: grid;
  gap: 6px;
  min-width: 0;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: #151b2a;
}
.prompt-input-group:focus-within { border-color: #508581; }
.prompt-input .prompt-input-label { margin: 0; color: var(--ink); font-size: 12px; }
.prompt-input-textarea {
  width: 100%;
  min-height: 3em;
  max-height: min(12em, 24vh);
  field-sizing: content;
  resize: vertical;
  padding: 2px 0;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--ink);
  font-size: 13px;
  line-height: 1.55;
}
.prompt-input-textarea:focus-visible { outline-offset: 2px; }
.prompt-input-footer {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
}
.prompt-input-action {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 5px 9px;
  font-size: 12px;
  white-space: nowrap;
}
.prompt-input-return { font-size: 14px; line-height: 1; opacity: 0.72; }
.prompt-input-stop-icon { width: 8px; height: 8px; border-radius: 2px; background: currentColor; }
</style>
