<script setup lang="ts">
import { computed, ref, onMounted, nextTick, onBeforeUnmount } from "vue";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { seconds, totalBeats, type Work } from "@momo/music-core";
import { clockLabel, newMoodWork } from "@momo/music-core/mood";
import { defaultInstrument, play, resolveInstrument, stop } from "@momo/audio-engine";
import Perform from "./Perform.vue";
import Studio from "./Studio.vue";
import ModelSettings from "./ModelSettings.vue";
import { profiles, message, type Profile } from "./model";
const page = ref("演奏"),
  work = ref(newMoodWork(defaultInstrument)),
  items = ref<Work[]>([]),
  models = ref<Profile[]>([]),
  settings = ref(false),
  warning = ref(""),
  busy = ref(false),
  preview = ref(""),
  practiceWork = ref<Work>(),
  studio = ref<InstanceType<typeof Studio>>();
const desktop = isTauri();
const midiLibraryKey = "momo-music.midi-library";
let libraryRevision = 0;
const compositions = computed(() => items.value.filter(w => !w.midi));
async function saveScore(score: Work) {
  if (desktop) await invoke("save_work", { work: score });
  const library = [score, ...items.value.filter(item => item.id !== score.id)];
  if (!desktop) localStorage.setItem(midiLibraryKey, JSON.stringify(library));
  libraryRevision++;
  items.value = library;
  if (work.value.id === score.id) work.value.scoreLyrics = score.scoreLyrics;
}
async function refresh() {
  try {
    const revision = ++libraryRevision;
    const scores = desktop ? await invoke<Work[]>("list_works") : JSON.parse(localStorage.getItem(midiLibraryKey) ?? "[]");
    if (revision === libraryRevision) items.value = scores;
  } catch (e) {
    warning.value = message(e);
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
function end() {
  stop();
  preview.value = "";
}
function navigate(p: string) {
  if (busy.value || page.value === p) return;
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
  try {
    await play(
      w.notes.filter((n) => !w.tracks.find((t) => t.id === n.track)?.muted),
      w.bpm,
      { start: 0, end: totalBeats(w) },
      false,
      () => {},
      end,
      () => resolveInstrument(w.mood?.snapshot?.instrument),
    );
  } catch (e) {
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
  <div class="app">
    <header class="top">
      <div class="brand">
        <i class="logo"
          ><b
            v-for="h in [12, 23, 16, 27, 10]"
            :style="{ height: h + 'px' }"
          ></b></i
        >Momo <em>Music</em>
      </div>
      <nav aria-label="工作室">
        <button
          v-for="p in ['演奏', '创造', '我的记录']"
          :disabled="busy"
          :class="{ on: page === p }"
          @click="navigate(p)"
        >
          {{ p }}
        </button>
      </nav>
    </header>
    <main :class="{ 'mood-main': page === '创造' && work.mood }">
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
          <button @click="navigate('创造')">返回创作</button>
        </div>
        <div class="panel records">
          <div v-if="!compositions.length" class="empty">
            <h2>还没有保存的作品</h2>
            <p>在创造模式绘制曲线并保存，即可在这里继续编辑。</p>
            <button class="cta" @click="navigate('创造')">
              打开创造工作台
            </button>
          </div>
          <article v-for="w in compositions">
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
            <time>{{ new Date((w.updated ?? 0) * 1000).toLocaleString() }}</time
            ><button :disabled="!w.notes.length" @click="listen(w)">
              {{ preview === w.id ? "停止" : "试听" }}</button
            ><button @click="open(w)">继续编辑</button>
          </article>
        </div>
      </section>
    </main>
    <ModelSettings
      v-if="settings"
      :profiles="models"
      @saved="savedModel"
      @close="settings = false"
    />
  </div>
</template>
