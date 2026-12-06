<script setup lang="ts">
import { computed, ref, shallowRef } from "vue";
import {
  blankProfile,
  currentModel,
  testModel,
  saveProfile,
  message,
  type Profile,
  type SavedProfile,
} from "./model";
const props = defineProps<{ profiles: SavedProfile[] }>(),
  emit = defineEmits<{ saved: []; close: [] }>();
const form = ref<Profile>({ ...(currentModel(props.profiles) ?? blankProfile()) }),
  saved = computed(() => props.profiles.find(profile => profile.id === form.value.id)),
  changedEndpoint = computed(() => saved.value && (
    saved.value.apiProtocol !== form.value.apiProtocol || saved.value.apiUrl !== form.value.apiUrl
  )),
  needsKey = computed(() => !saved.value || changedEndpoint.value),
  key = ref(""),
  status = ref(""),
  busy = ref(false);
const cancel = shallowRef<() => Promise<unknown>>();
function selectProfile(event: Event) {
  const id = (event.target as HTMLSelectElement).value;
  form.value = { ...(props.profiles.find(profile => profile.id === id) ?? blankProfile()) };
  key.value = "";
  status.value = "";
}
async function submit(test: boolean) {
  if (busy.value) return;
  busy.value = true;
  status.value = test ? "正在通过 Momo Base 验证模型…" : "正在保存…";
  try {
    if (test) {
      const task = testModel(form.value, key.value);
      cancel.value = task.cancel;
      await task.result;
      status.value = "连接成功，模型已返回响应";
    } else {
      await saveProfile(form.value, key.value);
      emit("saved");
    }
  } catch (e) {
    status.value = message(e);
  } finally {
    busy.value = false;
    cancel.value = undefined;
  }
}
</script>
<template>
  <div class="scrim">
    <form
      class="dialog"
      @submit.prevent="submit(($event.submitter as HTMLButtonElement | null)?.value === 'test')"
      role="dialog"
      aria-modal="true"
      aria-label="模型设置"
    >
      <div class="heading">
        <div>
          <div class="crumb">Momo Base · Harness</div>
          <h2>模型设置</h2>
        </div>
        <button type="button" :disabled="busy" @click="emit('close')">
          关闭
        </button>
      </div>
      <fieldset :disabled="busy" @input="status = ''">
        <label>创作模型
          <select :value="saved?.id ?? ''" @change="selectProfile">
            <option v-for="profile in profiles" :key="profile.id" :value="profile.id">
              {{ profile.name }} · {{ profile.model }}{{ profile.active ? "（使用中）" : "" }}
            </option>
            <option value="">＋ 添加模型</option>
          </select>
        </label>
        <div class="pair">
        <label>配置名称
          <input v-model.trim="form.name" required maxlength="100" placeholder="为模型起个名字" />
        </label>
        <label
          >接口协议<select v-model="form.apiProtocol">
            <option value="openai">OpenAI 兼容</option>
            <option value="anthropic">Anthropic</option>
            <option value="gemini">Gemini</option>
          </select></label
        >
        </div>
        <label
          >服务地址<input
            type="url"
            v-model.trim="form.apiUrl"
            required /></label
        ><label
          >模型 ID<input
            v-model.trim="form.model"
            required
            placeholder="服务商提供的完整模型 ID"
        /></label>
        <label
          >API Key<input
            type="password"
            v-model.trim="key"
            autocomplete="off"
            :required="needsKey"
            :placeholder="changedEndpoint ? '接口已变更，请重新填写密钥' : needsKey ? '填写此模型的密钥' : '留空沿用此模型已保存的密钥'"
        /></label>
      </fieldset>
      <p role="status">{{ status || "应用后，作曲、填词、润色和取名将统一使用此模型。" }}</p>
      <div class="actions">
        <button type="button" v-if="busy && cancel" @click="cancel()">
          取消测试</button
        ><button class="cta" type="submit" value="save" :disabled="busy">保存并应用</button>
        <button type="submit" value="test" :disabled="busy">测试连接</button>
      </div>
    </form>
  </div>
</template>

<style scoped>
h2 { margin: 0; }
.pair { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.actions { justify-content: flex-end; }
.dialog select, .dialog input { width: 100%; }
.dialog p { line-height: 1.6; overflow-wrap: anywhere; }
</style>
