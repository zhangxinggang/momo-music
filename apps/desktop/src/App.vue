<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, onMounted, onBeforeUnmount } from "vue";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { seconds, totalBeats, type Work } from "@momo/music-core";
import { migrateLyricLayers } from "@momo/music-core/lyric-timing";
import { clockLabel, newMoodWork } from "@momo/music-core/mood";
import { activeCurve } from "@momo/music-core/mood-curve";
import { defaultInstrument, play, playMaster, resolveInstrument, stop } from "@momo/audio-engine";
import { arrangementForSave, backingFor } from "@momo/music-core/arrangement";
import { loadMasterTrack, loadVocalTrack } from "./vocal-track";
import PlaybackSeek from "./PlaybackSeek.vue";
import { readWorkLyricLines } from "./manual-notation";
import Perform from "./Perform.vue";
import Studio from "./Studio.vue";
import ModelSettings from "./ModelSettings.vue";
import { profiles, currentModel, message, type SavedProfile } from "./model";
import { product, storageKey } from "./product";
const page = ref("演奏"),
  work = ref(newMoodWork(defaultInstrument)),
  items = ref<Work[]>([]),
  models = ref<SavedProfile[]>([]),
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
type RecordPage = { page: number; total: number; works: Work[] };
const recordPage = shallowRef<RecordPage>({page:1,total:0,works:[]});
const recordSize = ref(8);
const recordList = ref<HTMLElement>();
const recordLoading = ref(false);
const previewTime = ref(0);
const lyricTarget = shallowRef<Work>();
const lyricsDialog = ref<HTMLDialogElement>();
const lines = computed(() => lyricTarget.value ? readWorkLyricLines(lyricTarget.value) : []);
const activeLine = computed(() => {
  if (preview.value !== lyricTarget.value?.id) return -1;
  let i = 0;
  while (i < lines.value.length && lines.value[i].at <= previewTime.value) i++;
  return i - 1;
});
async function showLyrics(w:Work) {
  lyricTarget.value = w;
  await nextTick();
  lyricsDialog.value?.showModal();
  lyricsDialog.value?.querySelector("[aria-current]")?.scrollIntoView({block:"center"});
}
const pageCount = computed(() => Math.max(1, Math.ceil(recordPage.value.total / recordSize.value)));
const pageNumbers = computed(() => {
  const first = Math.max(1, Math.min(recordPage.value.page - 2, pageCount.value - 4));
  return Array.from({ length: Math.min(pageCount.value, 5) }, (_, i) => first + i);
});
let recordRequest = 0;
async function queryRecords(page = recordPage.value.page, size = recordSize.value) {
  const request = ++recordRequest;
  recordLoading.value = true;
  try {
    let result: RecordPage;
    if (desktop) {
      result = await invoke<RecordPage>("list_record_page", { page, size });
      result.works = result.works.map(migrateLyricLayers);
    } else {
      const works = items.value.filter(w => !w.midi);
      page = Math.max(1, Math.min(page, Math.ceil(works.length / size)));
      result = { page, total: works.length, works: works.slice((page-1)*size, page*size) };
    }
    if (request !== recordRequest) return;
    recordSize.value = size;
    recordPage.value = result;
    await nextTick();
    recordList.value?.scrollTo(0, 0);
  } catch (e) {
    warning.value = "读取作品失败 · " + message(e);
  } finally {
    if (request === recordRequest) recordLoading.value = false;
  }
}
function trackCount(w: Work) {
  return w.tracks.length + new Set(w.arrangement?.events.map(n => n.part)).size + Number(!!w.vocal);
}
async function saveScore(score: Work) {
  if (score.mood?.band) score.arrangement = arrangementForSave(score);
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
    await queryRecords();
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
  if (p === "我的记录") void queryRecords();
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
async function listen(w: Work, from?: number) {
  if (from === undefined && preview.value === w.id) {
    end();
    return;
  }
  end();
  preview.value = w.id;
  previewTime.value = from ?? 0;
  const start = previewTime.value * w.bpm / 60;
  const request = previewRequest;
  try {
    if (desktop && w.vocal?.masterId) {
      const mix = await loadMasterTrack(w).catch(e => {
        if (request === previewRequest) warning.value = "母带读取失败，改用实时合奏。" + message(e);
      });
      if (request !== previewRequest) return;
      if (mix) {
        await playMaster(mix, previewTime.value,
          t => { if (request === previewRequest) previewTime.value = t; },
          () => { if (request === previewRequest) preview.value = ""; });
        return;
      }
    }
    const vocal = desktop && w.vocal ? await loadVocalTrack(w).catch(e => {
      if (request === previewRequest) warning.value = message(e);
      return undefined;
    }) : undefined;
    if (request !== previewRequest) return;
    await play(
      w.notes.filter((n) => !w.tracks.find((t) => t.id === n.track)?.muted),
      w.bpm,
      { start, end: totalBeats(w) },
      false,
      beat => {
        if (request === previewRequest) previewTime.value = beat * 60 / w.bpm;
      },
      () => { if (request === previewRequest) preview.value = ""; },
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
const navArt: Record<string, string> = {
  演奏: "M3 5h18v14H3z M9 5v14 M15 5v14 M8 5v7h2V5 M14 5v7h2V5",
  创造: "M2 12h3l2-6 3 13 3-16 3 14 2-7 1 2h3",
  我的记录: "M4 5v14 M9 5v14 M14 6l5 12 M13 6l3-1 5 13-3 1z",
};
function trackHue(w:Work) {
  const colors = w.mood?.drawMode === "waveform" ? [262, 300, 326, 221] : [168, 191, 212, 239];
  return colors[Array.from(w.title).reduce((v,c)=>v+c.charCodeAt(0),0)%colors.length];
}
function thumbnail(w: Work) {
  if (w.mood) {
    const curve = activeCurve(w.mood);
    const wave = w.mood.drawMode === "waveform";
    return (wave ? [1, -1] : [1]).map(side => ({ id: w.id + side, color: "#72e4de",
      points: curve.map(p => `${p.x * 100},${(1 - side * p.y) * (wave ? 15 : 30)}`).join(" ") }));
  }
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
          :key="p"
          :disabled="busy || !!deletingWorkId"
          :class="{ on: page === p }"
          :aria-current="page === p ? 'page' : undefined"
          @click="navigate(p)"
        >
          <svg class="mode-icon" aria-hidden="true" viewBox="0 0 24 24"><path :d="navArt[p]"/></svg>
          {{ p }}
        </button>
      </nav>
      <div v-if="desktop" class="window-controls" role="group" aria-label="窗口控制">
        <button type="button" aria-label="最小化" @click="windowAction('minimize')"><span class="window-minimize" aria-hidden="true"></span></button>
        <button type="button" aria-label="最大化或还原" @click="windowAction('toggleMaximize')"><span class="window-maximize" aria-hidden="true"></span></button>
        <button type="button" class="window-close" aria-label="关闭窗口" @click="windowAction('close')"><span aria-hidden="true"></span></button>
      </div>
    </header>
    <main :class="{ 'records-main': page === '我的记录', 'mood-main': page === '创造' && work.mood, 'perform-main': page === '演奏' }">
      <div v-if="warning" class="notice" role="alert">
        {{ warning }} <button @click="warning = ''">关闭</button>
      </div>
      <Perform v-if="page === '演奏'" :works="items" :practice-work="practiceWork" :save-score="saveScore"
        @load-works="refresh" @create="navigate('创造')" />
      <Studio
        ref="studio"
        v-show="page === '创造'"
        v-model="work"
        :library="items"
        :profile="currentModel(models)"
        @busy="busy = $event"
        @saved="refresh"
        @settings="configure"
        @fresh="fresh"
        @practice="practice"
      />
      <section class="record-library" v-if="page === '我的记录'">
        <div class="heading">
          <div>
            <div class="crumb">MOMO / LIBRARY</div>
            <h1>我的记录</h1>
          </div>
          <button :disabled="!!deletingWorkId" @click="navigate('创造')">返回创作</button>
        </div>
        <div class="panel records" :aria-busy="recordLoading">
          <div ref="recordList" class="record-list">
            <div v-if="recordLoading && !recordPage.total" class="empty" role="status">正在读取作品…</div>
            <div v-else-if="!recordPage.total" class="empty">
              <h2>还没有保存的作品</h2>
              <p>在创造模式绘制曲线并保存，即可在这里继续编辑。</p>
              <button class="cta" @click="navigate('创造')">
                打开创造工作台
              </button>
            </div>
            <article v-for="(w,index) in recordPage.works" :key="w.id" :class="{ 'is-playing': preview === w.id }"
              :style="{ '--hue': trackHue(w) }">
              <span class="catalog-index" aria-hidden="true">{{ String((recordPage.page-1)*recordSize + index+1).padStart(2,"0") }}</span>
              <svg class="record-visual" viewBox="-4 -4 108 38" aria-hidden="true">
                <defs>
                  <linearGradient :id="'take-'+index" x1="0" x2="1" y1="0" y2="0">
                    <stop stop-color="hsl(var(--hue) 94% 72%)"/>
                    <stop offset="1" stop-color="hsl(calc(var(--hue) + 50) 95% 72%)"/>
                  </linearGradient>
                </defs>
                <polyline
                  v-for="c in thumbnail(w)"
                  :points="c.points"
                  :stroke="w.mood ? 'url(#take-'+index+')' : c.color"
                  fill="none"
                  stroke-linejoin="round"
                  stroke-width="1.5"
                />
                <line v-if="preview===w.id && seconds(w)>0" :x1="100*previewTime/seconds(w)" :x2="100*previewTime/seconds(w)" y1="-4" y2="34" stroke="white"/>
              </svg>
              <div class="record-name">
                <strong :title="w.title">
                  <span>{{ w.title }}</span>
                  <i v-if="w.mood">{{ w.mood.drawMode === "waveform" ? "自定义" : "心情" }}</i>
                </strong>
                <small v-if="w.mood && !w.mood.snapshot">待生成 · {{ clockLabel(w.mood.durationSeconds) }}</small>
                <small v-else
                  >{{ clockLabel(Math.round(seconds(w))) }} · {{ Math.round(w.bpm) }} BPM · {{ trackCount(w) }} 轨{{ w.vocal?.masterId ? " · 含母带" : w.vocal ? " · 含人声" : "" }}</small
                >
              </div>
              <PlaybackSeek v-if="w.notes.length" :duration="seconds(w)" :position="preview === w.id ? previewTime : 0"
                :label="w.title+' 播放进度'" :disabled="!!deletingWorkId" @seek="listen(w,$event)" />
              <time>{{ new Date((w.updated ?? 0) * 1000).toLocaleString() }}</time>
              <div class="record-actions">
                <button class="record-play" :disabled="!w.notes.length || !!deletingWorkId" @click="listen(w)">
                  {{ preview === w.id ? "停止" : "播放" }}
                </button>
                <button aria-haspopup="dialog" @click="showLyrics(w)">查看歌词</button>
                <button :disabled="!!deletingWorkId" @click="open(w)">继续编辑</button>
                <button class="record-delete" :disabled="!!deletingWorkId"
                  :aria-label="`删除 ${w.title}`" @click="confirmRemoval(w)">
                  {{ deletingWorkId === w.id ? "删除中…" : "删除" }}
                </button>
              </div>
            </article>
          </div>
          <footer v-if="recordPage.total" class="record-footer">
            <div role="navigation" aria-label="作品分页" class="record-pager">
              <span aria-live="polite">共 {{ recordPage.total }} 首</span>
              <select :value="recordSize" aria-label="每页作品数" :disabled="recordLoading || !!deletingWorkId"
                @change="queryRecords(1, Number(($event.target as HTMLSelectElement).value))">
                <option v-for="size in [8, 12, 20]" :key="size" :value="size">{{ size }} 首 / 页</option>
              </select>
              <button aria-label="上一页" :disabled="recordLoading || !!deletingWorkId || recordPage.page <= 1"
                @click="queryRecords(recordPage.page-1)">‹</button>
              <button v-for="n in pageNumbers" :key="n" :aria-current="n === recordPage.page ? 'page' : undefined"
                :aria-label="`第 ${n} 页`" :disabled="recordLoading || !!deletingWorkId"
                @click="queryRecords(n)">{{ n }}</button>
              <button aria-label="下一页" :disabled="recordLoading || !!deletingWorkId || recordPage.page >= pageCount"
                @click="queryRecords(recordPage.page+1)">›</button>
            </div>
          </footer>
        </div>
      </section>
    </main>
    <dialog ref="lyricsDialog" class="dialog record-lyrics" aria-labelledby="lyric-heading" @close="lyricTarget = undefined">
      <template v-if="lyricTarget">
        <header><h2 id="lyric-heading">{{ lyricTarget.title }}</h2>
          <button autofocus @click="lyricsDialog?.close()">关闭</button></header>
        <section v-if="lines.length">
          <button v-for="(line,i) in lines" :key="i" :aria-current="i===activeLine || undefined"
            @click="listen(lyricTarget!,line.at)">{{ line.text }}</button>
        </section>
        <p v-else>{{ lyricTarget.lyricText || lyricTarget.mood?.lyricDraft || '这首作品还没有歌词。' }}</p>
        <footer v-if="lyricTarget.notes.length">
          <button @click="listen(lyricTarget)">{{ preview===lyricTarget.id ? '停止' : '播放' }}</button>
          <PlaybackSeek :duration="seconds(lyricTarget)" :position="preview===lyricTarget.id ? previewTime : 0"
            @seek="listen(lyricTarget!,$event)" />
        </footer>
      </template>
    </dialog>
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
