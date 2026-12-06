<script setup lang="ts">
import Conversation from "./ai-elements/Conversation.vue";
import Message from "./ai-elements/Message.vue";
import type { StudioTurn } from "./studio-conversation";

defineProps<{ turns: StudioTurn[]; label: string; empty: string; canOpenScore?: boolean }>();
const emit = defineEmits<{ openScore: [] }>();
</script>

<template>
  <Conversation :label="label">
    <p v-if="!turns.length" class="conversation-empty">{{ empty }}</p>
    <div v-for="(turn, index) in turns" :key="index" class="conversation-turn">
      <Message from="user">
        <p class="message-text">{{ turn.prompt }}</p>
      </Message>
      <Message from="assistant">
        <p class="message-status" :class="'is-' + turn.state">
          <span v-if="turn.state === 'working'" class="working-dot" aria-hidden="true"></span>
          {{ turn.status }}
        </p>
        <p v-if="turn.body" class="message-text">{{ turn.body }}</p>
        <div v-if="canOpenScore && turn.openScore && index === turns.length - 1" class="message-actions">
          <button type="button" @click="emit('openScore')">查看律动快照 <span aria-hidden="true">↗</span></button>
        </div>
      </Message>
    </div>
  </Conversation>
</template>

<style scoped>
.conversation-empty { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.65; }
.conversation-turn { display: grid; gap: 9px; }
.conversation-turn + .conversation-turn { padding-top: 13px; border-top: 1px solid #2a3348; }
.message-status, .message-text { margin: 0; white-space: pre-wrap; }
.message-status { font-weight: 600; }
.message-status.is-error { color: #ffb1a8; }
.message-status.is-working, .message-status.is-cancelled { color: var(--muted); font-weight: 500; }
.working-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-right: 3px;
  border-radius: 50%;
  vertical-align: 2px;
  background: var(--mint);
  animation: pulse 1.4s ease-in-out infinite alternate;
}
.message-actions button { color: var(--mint); padding: 3px 8px; font-size: 12px; }
@keyframes pulse { to { opacity: 0.28; } }
@media (prefers-reduced-motion: reduce) { .working-dot { animation: none; } }
</style>
