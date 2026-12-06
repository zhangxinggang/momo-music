<script setup lang="ts">
import { ref } from "vue";
import StudioConversation from "./StudioConversation.vue";
import { listModelConversations, listModelHistory, message, type HistorySummary } from "./model";
import { presentHistoryTurns, type StudioTurn } from "./studio-conversation";

const dialog = ref<HTMLDialogElement>();
const sessions = ref<HistorySummary[]>([]);
const turns = ref<StudioTurn[]>([]);
const selected = ref<HistorySummary>();
const loading = ref(false);
const error = ref("");
let revision = 0;

async function show(session: HistorySummary) {
  const request = ++revision;
  selected.value = session;
  turns.value = [];
  loading.value = true;
  error.value = "";
  try {
    const result = await listModelHistory(session.workId);
    if (request === revision) turns.value = presentHistoryTurns(result[session.kind], session.kind);
  } catch (e) {
    if (request === revision) error.value = message(e);
  } finally {
    if (request === revision) loading.value = false;
  }
}
async function open() {
  const request = ++revision;
  sessions.value = [];
  selected.value = undefined;
  turns.value = [];
  loading.value = true;
  error.value = "";
  dialog.value?.showModal();
  try {
    const list = await listModelConversations();
    if (request !== revision) return;
    sessions.value = list;
    if (list.length) await show(list[0]);
  } catch (e) {
    if (request === revision) error.value = message(e);
  } finally {
    if (request === revision) loading.value = false;
  }
}
defineExpose({ open });
</script>

<template>
  <dialog ref="dialog" class="dialog studio-history" aria-labelledby="studio-history-title" @close="revision++">
    <div class="heading">
      <h2 id="studio-history-title">对话历史</h2>
      <button type="button" @click="dialog?.close()">关闭</button>
    </div>
    <div class="history-body">
      <div v-if="sessions.length" class="history-sessions">
        <button v-for="session in sessions" :key="session.workId + session.kind" type="button"
          :aria-pressed="selected === session" @click="show(session)">
          {{ session.title || "未保存画布" }}
          <small>{{ session.kind === "notes" ? "曲线作曲" : "旋律配词" }}</small>
        </button>
      </div>
      <div v-if="loading || error" class="history-messages">
        <p v-if="loading" role="status">正在读取会话…</p>
        <p v-else role="alert">{{ error }}</p>
      </div>
      <StudioConversation v-else class="history-messages" :key="selected?.workId + ':' + (selected?.kind ?? '')"
        :turns="turns" label="会话记录" empty="暂无对话记录" />
    </div>
  </dialog>
</template>

<style scoped>
.studio-history { width: min(760px, calc(100% - 30px)); color: var(--ink); }
.studio-history::backdrop { background: #090d18c9; }
.history-body { display: flex; gap: 14px; margin-top: 12px; }
.history-sessions {
  display: flex;
  flex-direction: column;
  gap: 5px;
  width: min(30%, 190px);
  min-width: 92px;
  max-height: 60vh;
  overflow: auto;
}
.history-sessions button { padding: 7px 10px; text-align: left; overflow-wrap: anywhere; }
.history-sessions small { display: block; }
.history-sessions [aria-pressed=true] { color: var(--mint); border-color: #6ca7a3; }
.history-messages { min-width: 0; flex: 1; height: min(60vh, 620px); border-radius: 9px; }
</style>
