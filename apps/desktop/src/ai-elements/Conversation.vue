<!--
  Copyright 2025 cwandev. SPDX-License-Identifier: Apache-2.0
  Adapted from AI Elements Vue Conversation, ConversationContent and ConversationScrollButton.
  https://github.com/vuepont/ai-elements-vue/tree/ef595379fb6678c36dec9a453e8e3302a295a52b/packages/elements/src/conversation
  See static/licenses/AI-Elements-Vue.txt.
-->
<script setup lang="ts">
import { onMounted, ref } from "vue";
import { StickToBottom } from "vue-stick-to-bottom";

defineProps<{ label: string }>();
const conversation = ref<InstanceType<typeof StickToBottom>>();
onMounted(() => {
  const view = conversation.value?.scrollRef;
  if (view) {
    view.tabIndex = 0;
    view.classList.add("conversation-viewport");
  }
});
</script>

<template>
  <StickToBottom ref="conversation" class="conversation" role="log" :aria-label="label" :initial="true"
    resize="instant" anchor="none">
    <div class="conversation-content">
      <slot />
    </div>
    <template #overlay="{ isAtBottom, scrollToBottom }">
      <button v-if="!isAtBottom" type="button" class="conversation-scroll-button"
        aria-label="回到最新消息" @click="scrollToBottom({ animation: 'instant' })">
        <span aria-hidden="true">↓</span> 最新消息
      </button>
    </template>
  </StickToBottom>
</template>

<style scoped>
.conversation {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 180px;
  overflow: hidden;
  background: #181e2e;
}
.conversation-content {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px 12px 19px;
}
.conversation :deep(.conversation-viewport) {
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: #526078 transparent;
}
.conversation-scroll-button {
  position: absolute;
  bottom: 10px;
  left: 50%;
  transform: translateX(-50%);
  border-radius: 20px;
  padding: 4px 10px;
  font-size: 12px;
  white-space: nowrap;
  box-shadow: 0 3px 9px #090e1a;
}
</style>
