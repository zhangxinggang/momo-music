<!--
  Copyright 2025 cwandev. SPDX-License-Identifier: Apache-2.0
  Adapted from AI Elements Vue Message and MessageContent.
  https://github.com/vuepont/ai-elements-vue/tree/ef595379fb6678c36dec9a453e8e3302a295a52b/packages/elements/src/message
  See static/licenses/AI-Elements-Vue.txt.
-->
<script setup lang="ts">
defineProps<{ from: "user" | "assistant" }>();
</script>

<template>
  <article class="message" :class="'is-' + from" :aria-label="from === 'user' ? '你' : 'Momo 助手'">
    <span v-if="from === 'assistant'" class="message-avatar" aria-hidden="true"><i></i><i></i><i></i></span>
    <div class="message-content"><slot /></div>
  </article>
</template>

<style scoped>
.message { display: flex; align-items: flex-start; gap: 8px; width: 100%; min-width: 0; }
.message.is-user { margin-left: auto; justify-content: flex-end; max-width: 85%; }
.message-content {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  color: var(--ink);
  font-size: 13px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.is-user .message-content {
  padding: 7px 11px;
  background: #2a3a49;
  border-radius: 12px 12px 3px 12px;
  color: #eef6fa;
}
.is-assistant .message-content { padding-block: 2px; }
.message-avatar {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  flex: 0 0 25px;
  height: 25px;
  border: 1px solid #365759;
  border-radius: 8px;
  background: #1f353e;
}
.message-avatar i { width: 2px; height: 8px; border-radius: 2px; background: var(--mint); }
.message-avatar i:nth-child(2) { height: 13px; }
.message-avatar i:nth-child(3) { height: 6px; }
</style>
