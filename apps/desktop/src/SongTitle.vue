<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from "vue";
import type { Work } from "@momo/music-core";
import { draftLines, scoreLines, parseTitleIdeas, recommendTitles, titlePrompt, type TitleIdea } from "@momo/music-core/song-title";
import { workProsody } from "@momo/music-core/lyric-prosody";
import { modelRequest, type Profile } from "./model";

const props = defineProps<{
  work: Work; existing: string[]; profile?: Profile; disabled: boolean;
  cantonese: boolean; thinking: boolean;
}>();
const emit = defineEmits<{ choose: [title: string] }>();
const dialog = ref<HTMLDialogElement>();
const opened = ref(false);
const draft = ref(false);
const page = ref(0);
const ideas = shallowRef<TitleIdea[]>([]);
const task = shallowRef<ReturnType<typeof modelRequest>>();
const notice = ref("");
const hasDraft = computed(() => !!props.work.mood?.lyricDraft?.trim());
const hasScore = computed(() => !!(props.work.words.length || props.work.scoreLyrics?.length
  || props.work.lyricText?.trim() || props.work.midi?.lyrics?.length));
const lines = computed(() => draft.value ? draftLines(props.work.mood?.lyricDraft ?? "") : scoreLines(props.work));
const result = computed(() => recommendTitles(lines.value, props.existing, ideas.value));
const visible = computed(() => result.value.candidates.slice(page.value*3, page.value*3+3));
const checks = computed(() => workProsody(props.work, props.cantonese));

function stop() {
  const pending = task.value;
  task.value = undefined;
  if (pending) void pending.cancel().catch(() => {});
}
function reset() {
  stop();
  ideas.value = [];
  page.value = 0;
  notice.value = "";
}
function open() {
  reset();
  draft.value = !hasScore.value;
  opened.value = true;
  dialog.value?.showModal();
}
function choose(title: string) {
  emit("choose", title);
  dialog.value?.close();
}
async function generate() {
  if (!props.profile || task.value) return;
  const prompt = titlePrompt(lines.value, props.cantonese, result.value.candidates.map(row => row.title));
  const pending = modelRequest(props.profile.id, prompt, undefined, undefined, props.thinking);
  task.value = pending;
  notice.value = "";
  try {
    const raw = await pending.result;
    if (task.value !== pending) return;
    const next = parseTitleIdeas(raw);
    if (!next.length) throw new Error("empty");
    ideas.value = next;
    page.value = 0;
  } catch {
    if (task.value === pending) notice.value = "没能取得新歌名，仍可选择已有候选。";
  } finally {
    if (task.value === pending) task.value = undefined;
  }
}
onBeforeUnmount(reset);
</script>

<template>
  <button type="button" class="suggest" :disabled="disabled || !(hasScore || hasDraft)"
    :title="hasScore || hasDraft ? '查看歌名候选与可唱性建议' : '填写歌词草稿或配词后可取名'" @click="open">取歌名</button>
  <dialog ref="dialog" class="dialog names" aria-labelledby="names-heading" @close="opened = false; reset()">
    <template v-if="opened">
      <header>
        <h2 id="names-heading">为歌词取名</h2>
        <button type="button" aria-label="关闭取名" @click="dialog?.close()">关闭</button>
      </header>
      <div class="source">
        <select v-if="hasDraft && hasScore" v-model="draft" aria-label="歌词来源" @change="reset">
          <option :value="false">已配歌词</option>
          <option :value="true">歌词草稿</option>
        </select>
        <span v-else>{{ draft ? "歌词草稿" : "已配歌词" }}</span>
        <span>已避开本地其他作品的同名候选</span>
      </div>
      <p v-if="result.hook">核心句 · {{ result.hook }}</p>
      <div class="options" aria-live="polite">
        <button v-for="item in visible" :key="item.title" type="button" @click="choose(item.title)">
          <strong>{{ item.title }}</strong>
          <span>{{ item.score }} 分</span>
          <small>{{ item.reason }}</small>
          <small v-if="item.source && item.source !== item.title">「{{ item.source }}」</small>
        </button>
        <p v-if="!visible.length">当前歌词没有合适的候选，可补充歌词或直接填写名称。</p>
      </div>
      <footer>
        <small>{{ ideas.length ? "AI 与本地候选" : "本地摘句" }} · 点击采用，评分仅供参考</small>
        <button v-if="result.candidates.length > 3" type="button"
          @click="page = (page + 1) % Math.ceil(result.candidates.length/3)">换一组</button>
      </footer>
      <div v-if="profile" class="ai">
        <span aria-live="polite">{{ notice || (task ? "正在取名…" : "AI 取名会将所选歌词发送至 " + profile.name) }}</span>
        <button v-if="task" type="button" @click="stop">停止</button>
        <button v-else type="button" class="cta" :disabled="!result.hook" @click="generate">AI 取名</button>
      </div>
      <details v-if="!draft && work.words.length">
        <summary>可唱性建议 · {{ checks.length }} 行</summary>
        <p v-if="!checks.length">未发现明显的节奏、拖腔或字调问题。</p>
        <div v-for="row in checks" :key="row.line">
          <p>第 {{ row.line }} 行 · {{ row.text }}</p>
          <small>{{ row.issues.join("。") }}</small>
        </div>
      </details>
    </template>
  </dialog>
</template>

<style scoped>
.suggest { flex: none; padding: 6px 10px; font-size: 13px; }
.names { color: var(--ink); width: min(496px, calc(100vw - 28px)); max-height: 88vh; overflow-wrap: anywhere; }
.names::backdrop { background: #0b0e19ba; }
header, footer, .source, .ai { display: flex; gap: 10px; justify-content: space-between; align-items: center; }
h2 { margin: 0; font-size: 18px; }
.names button, select { font-size: 13px; padding: 6px 10px; flex: none; }
.source, footer, .ai, details { margin-top: 14px; }
.source, .ai, small { font-size: 12px; color: var(--muted); line-height: 1.6; }
.options { display: grid; gap: 8px; margin-top: 12px; }
.options button { display: grid; grid-template-columns: 1fr auto; text-align: left; padding: 12px 14px; gap: 4px; }
.options button:hover { border-color: var(--mint); }
.options strong { font-size: 16px; }
.options span { color: var(--mint); }
.options small { grid-column: 1/-1; font-weight: 400; }
details { border-top: 1px solid var(--line); padding-top: 14px; }
summary { cursor: pointer; }
details p { margin-bottom: 3px; }
</style>
