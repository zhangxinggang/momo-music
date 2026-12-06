<script setup lang="ts">
import { ref } from "vue";
import {
  blankProfile,
  modelRequest,
  saveProfile,
  message,
  type Profile,
} from "./model";
const props = defineProps<{ profiles: Profile[] }>(),
  emit = defineEmits<{ saved: []; close: [] }>();
const form = ref<Profile>({ ...(props.profiles[0] ?? blankProfile()) }),
  key = ref(""),
  status = ref(""),
  busy = ref(false);
let cancel: (() => Promise<unknown>) | undefined;
async function submit(test: boolean) {
  busy.value = true;
  status.value = test ? "正在通过 Harness 验证模型…" : "正在保存…";
  try {
    if (test) {
      const task = modelRequest(form.value, key.value, '返回 {"ok":true}');
      cancel = task.cancel;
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
    cancel = undefined;
  }
}
</script>
<template>
  <div class="scrim">
    <form
      class="dialog"
      @submit.prevent="submit(false)"
      role="dialog"
      aria-modal="true"
      aria-label="模型设置"
    >
      <div class="heading">
        <h2>模型设置</h2>
        <button type="button" :disabled="busy" @click="emit('close')">
          关闭
        </button>
      </div>
      <fieldset :disabled="busy">
        <label
          >接口协议<select v-model="form.apiProtocol">
            <option value="openai">OpenAI 兼容</option>
            <option value="anthropic">Anthropic</option>
            <option value="gemini">Gemini</option>
          </select></label
        >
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
            placeholder="留空沿用已保存的密钥"
        /></label>
      </fieldset>
      <p role="status">{{ status }}</p>
      <div class="actions">
        <button type="button" v-if="busy && cancel" @click="cancel()">
          取消测试</button
        ><button type="button" :disabled="busy" @click="submit(true)">
          测试连接</button
        ><button class="cta" :disabled="busy">保存</button>
      </div>
    </form>
  </div>
</template>
