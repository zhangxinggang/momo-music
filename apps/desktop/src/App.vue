<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount } from "vue";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { seconds, totalBeats, type Work } from "@momo/music-core";
import { migrateLyricLayers } from "@momo/music-core/lyric-timing";
import { clockLabel, newMoodWork } from "@momo/music-core/mood";
import { defaultInstrument, play, resolveInstrument, stop } from "@momo/audio-engine";
import { arrange, backingFor } from "@momo/music-core/arrangement";
import { loadVocalTrack } from "./vocal-track";
import Perform from "./Perform.vue";
import Studio from "./Studio.vue";
import ModelSettings from "./ModelSettings.vue";
import { profiles, message, type Profile } from "./model";
import { product, storageKey } from "./product";
const page = ref("演奏"),
  work = ref(newMoodWork(defaultInstrument)),
  items = ref<Work[]>([]),
  models = ref<Profile[]>([]),
  settings = ref(false),
  warning = ref(""),
  busy = ref(false),
  deletingWorkId = ref(""),
  deleteTarget = ref<Work>(),
  deleteDialog = ref<HTMLDialogElement>(),
  deleteError = ref(""),
  preview = ref(""),
  practiceWork = ref<Work>(),
  studio = ref<InstanceType<typeof Studio>>();
const desktop = isTauri();
async function windowAction(action: "minimize" | "toggleMaximize" | "close") {
  try { await getCurrentWindow()[action](); }
  catch (error) { warning.value = message(error); }
}
const midiLibraryKey = storageKey("midi-library");
const brandName = product.brandAccent
  ? product.productName.slice(0, -product.brandAccent.length).trimEnd()
  : product.productName;
let libraryRevision = 0;
const compositions = computed(() => items.value.filter(w => !w.midi));
async function saveScore(score: Work) {
  if (score.mood?.band) score.arrangement = arrange(score);
  if (desktop) await invoke("save_work", { work: score });
  const library = [score, ...items.value.filter(item => item.id !== score.id)];
  if (!desktop) localStorage.setItem(midiLibraryKey, JSON.stringify(library));
  libraryRevision++;
  items.value = library;
  if (work.value.id === score.id) Object.assign(work.value, {arrangement:score.arrangement,words:score.words, previousLyricWords:score.previousLyricWords, scoreLyrics:score.scoreLyrics, lyricText:score.lyricText, vocal:score.vocal});
  if(practiceWork.value?.id===score.id) practiceWork.value=score;
}
async function refresh() {
  try {
    const revision = ++libraryRevision;
    const scores = desktop ? await invoke<Work[]>("list_works") : JSON.parse(localStorage.getItem(midiLibraryKey) ?? "[]");
    if (revision === libraryRevision) items.value = (scores as Work[]).map(migrateLyricLayers);
  } catch (e) {
    warning.value = message(e);
  }
}
function confirmRemoval(record: Work) {
  if (deletingWorkId.value || busy.value || deleteDialog.value?.open) return;
  deleteError.value = "";
  deleteTarget.value = record;
  deleteDialog.value?.showModal();
}
async function removeWork() {
  const record = deleteTarget.value;
  if (!record || deletingWorkId.value || busy.value) return;
  deletingWorkId.value = record.id;
  deleteError.value = "";
  try {
    if (desktop) await invoke("delete_work", { id: record.id });
    const library = items.value.filter(item => item.id !== record.id);
    if (!desktop) localStorage.setItem(midiLibraryKey, JSON.stringify(library));
    libraryRevision++;
    if (preview.value === record.id) end();
    items.value = library;
    if (work.value.id === record.id) work.value = newMoodWork(defaultInstrument);
    deleteDialog.value?.close();
  } catch (e) {
    deleteError.value = "删除作品失败 · " + message(e);
  } finally {
    deletingWorkId.value = "";
  }
}
async function refreshModels() {
  models.value = await profiles();
}
async function savedModel() {
  try {
    await refreshModels();
    settings.value = false;
  } catch (e) {
    warning.value = message(e);
  }
}
let previewRequest = 0;
function end() {
  previewRequest++;
  stop();
  preview.value = "";
}
function navigate(p: string) {
  if (busy.value || deletingWorkId.value || page.value === p) return;
  end();
  studio.value?.halt();
  practiceWork.value = undefined;
  page.value = p;
  if (p === "我的记录" && desktop) void refresh();
}
function practice() {
  if (busy.value || !work.value.notes.length) return;
  end();
  studio.value?.halt();
  practiceWork.value = work.value;
  page.value = "演奏";
}
function fresh() {
  if (!studio.value?.canLeave()) return;
  work.value = newMoodWork(defaultInstrument);
}
function open(w: Work) {
  if (studio.value && !studio.value.canLeave()) return;
  end();
  work.value = structuredClone(JSON.parse(JSON.stringify(w)));
  page.value = "创造";
}
async function listen(w: Work) {
  if (preview.value === w.id) {
    end();
    return;
  }
  end();
  preview.value = w.id;
  const request = previewRequest;
  try {
    const vocal = desktop && w.vocal ? await loadVocalTrack(w).catch(e => {
      if (request === previewRequest) warning.value = message(e);
      return undefined;
    }) : undefined;
    if (request !== previewRequest) return;
    await play(
      w.notes.filter((n) => !w.tracks.find((t) => t.id === n.track)?.muted),
      w.bpm,
      { start: 0, end: totalBeats(w) },
      false,
      () => {},
      () => { preview.value = ""; },
      () => resolveInstrument(w.mood?.instrument),
      vocal,
      backingFor(w),
    );
  } catch (e) {
    if (request !== previewRequest) return;
    end();
    warning.value = message(e);
  }
}
function configure() {
  if (desktop) settings.value = true;
  else warning.value = "请在桌面应用中配置模型和保存作品。";
}
function thumbnail(w: Work) {
  if (w.mood) return [{ id: w.id, color: "#72e4de",
    points: w.mood.curve.map(p => `${p.x * 100},${(1 - p.y) * 30}`).join(" ") }];
  return w.tracks.flatMap((t) =>
    t.curves.map((c) => ({
      id: c.id,
      color: t.color,
      points: c.points
        .map(
          (p) =>
            (p.beat / totalBeats(w)) * 100 + "," + ((96 - p.pitch) / 60) * 30,
        )
        .join(" "),
    })),
  );
}
onMounted(async () => {
  void refresh();
  if (desktop) {
    try {
      await refreshModels();
    } catch (e) {
      warning.value = message(e);
    }
  }
});
onBeforeUnmount(end);
</script>
<template>
  <div class="app" :class="{ 'desktop-shell': desktop }">
    <header class="top" :data-tauri-drag-region="desktop ? '' : undefined">
      <div class="brand" :data-tauri-drag-region="desktop ? '' : undefined">
        <img v-if="product.logo" class="brand-image" :src="'/' + product.logo" alt="" />
        <i v-else class="logo" aria-hidden="true"
          ><b
            v-for="h in [12, 23, 16, 27, 10]"
            :style="{ height: h + 'px' }"
          ></b></i
        >{{ brandName }} <em v-if="product.brandAccent">{{ product.brandAccent }}</em>
      </div>
      <nav aria-label="工作室">
        <button
          v-for="p in ['演奏', '创造', '我的记录']"
          :disabled="busy || !!deletingWorkId"
          :class="{ on: page === p }"
          @click="navigate(p)"
        >
          {{ p }}
        </button>
      </nav>
      <div v-if="desktop" class="window-controls" role="group" aria-label="窗口控制">
        <button type="button" aria-label="最小化" @click="windowAction('minimize')"><span class="window-minimize" aria-hidden="true"></span></button>
        <button type="button" aria-label="最大化或还原" @click="windowAction('toggleMaximize')"><span class="window-maximize" aria-hidden="true"></span></button>
        <button type="button" class="window-close" aria-label="关闭窗口" @click="windowAction('close')"><span aria-hidden="true"></span></button>
      </div>
    </header>
    <main :class="{ 'mood-main': page === '创造' && work.mood, 'perform-main': page === '演奏' }">
      <div v-if="warning" class="notice" role="alert">
        {{ warning }} <button @click="warning = ''">关闭</button>
      </div>
      <Perform v-if="page === '演奏'" :works="items" :practice-work="practiceWork" :save-score="saveScore"
        @load-works="refresh" @create="navigate('创造')" />
      <Studio
        ref="studio"
        v-show="page === '创造'"
        v-model="work"
        :profile="models[0]"
        @busy="busy = $event"
        @saved="refresh"
        @settings="configure"
        @fresh="fresh"
        @practice="practice"
      />
      <section v-if="page === '我的记录'">
        <div class="heading">
          <div>
            <div class="crumb">工作室 / 作品库</div>
            <h1>我的记录</h1>
          </div>
          <button :disabled="!!deletingWorkId" @click="navigate('创造')">返回创作</button>
        </div>
        <div class="panel records">
          <div v-if="!compositions.length" class="empty">
            <h2>还没有保存的作品</h2>
            <p>在创造模式绘制曲线并保存，即可在这里继续编辑。</p>
            <button class="cta" @click="navigate('创造')">
              打开创造工作台
            </button>
          </div>
          <article v-for="w in compositions" :key="w.id">
            <svg viewBox="0 0 100 30" aria-hidden="true">
              <polyline
                v-for="c in thumbnail(w)"
                :points="c.points"
                :stroke="c.color"
                fill="none"
                stroke-width="1.5"
              />
            </svg>
            <div>
              <strong>{{ w.title }}</strong>
              <small v-if="w.mood && !w.mood.snapshot">待生成 · {{ clockLabel(w.mood.durationSeconds) }}</small>
              <small v-else
                >{{ w.tracks.length }} 轨 · {{ w.bpm }} BPM ·
                {{ seconds(w).toFixed(1) }} 秒</small
              >
            </div>
            <time>{{ new Date((w.updated ?? 0) * 1000).toLocaleString() }}</time>
            <div class="record-actions">
              <button :disabled="!w.notes.length || !!deletingWorkId" @click="listen(w)">
                {{ preview === w.id ? "停止" : "试听" }}
              </button>
              <button :disabled="!!deletingWorkId" @click="open(w)">继续编辑</button>
              <button class="record-delete" :disabled="!!deletingWorkId"
                :aria-label="`删除 ${w.title}`" @click="confirmRemoval(w)">
                {{ deletingWorkId === w.id ? "删除中…" : "删除" }}
              </button>
            </div>
          </article>
        </div>
      </section>
    </main>
    <dialog ref="deleteDialog" class="dialog delete-dialog" aria-labelledby="delete-work-heading"
      aria-describedby="delete-work-detail" @cancel="deletingWorkId && $event.preventDefault()" @close="deleteTarget = undefined">
      <form @submit.prevent="removeWork">
        <h2 id="delete-work-heading">删除作品</h2>
        <p id="delete-work-detail">「{{ deleteTarget?.title }}」会从「我的记录」和「我的曲谱」移除。
          <template v-if="deleteTarget?.id === work.id">当前编辑的版本也会关闭。</template></p>
        <p v-if="deleteError" class="delete-error" role="alert">{{ deleteError }}</p>
        <div class="actions delete-actions">
          <button type="button" autofocus :disabled="!!deletingWorkId" @click="deleteDialog?.close()">取消</button>
          <button type="submit" class="delete-confirm" :disabled="!!deletingWorkId">
            {{ deletingWorkId ? "删除中…" : "删除作品" }}
          </button>
        </div>
      </form>
    </dialog>
    <ModelSettings
      v-if="settings"
      :profiles="models"
      @saved="savedModel"
      @close="settings = false"
    />
  </div>
</template>
