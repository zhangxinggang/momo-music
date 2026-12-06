import assert from "node:assert/strict";
import test from "node:test";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { blankProfile, currentModel, modelRequest, profiles, saveProfile, testModel } from "./model.ts";

test("title, score and lyric requests use the selected momo-base profile ID", async (t) => {
  globalThis.window = { crypto };
  t.after(() => { clearMocks(); delete globalThis.window; });
  const models = [
    { ...blankProfile(), model: "old", active: true },
    { ...blankProfile(), model: "chosen", active: false },
  ];
  const requests = [];
  mockIPC((command, payload) => {
    if (command === "list_profiles") return models;
    if (command === "save_profile") {
      for (const item of models) item.active = item.id === payload.profile.id;
      return;
    }
    requests.push({ command, payload });
    return '{"ok":true}';
  });
  await testModel(models[1], "draft-key").result;
  assert.equal(requests[0].payload.test.key, "draft-key");
  assert.equal(currentModel(await profiles()).model, "old");
  await saveProfile(models[1], "");
  const selected = currentModel(await profiles());
  assert.equal(selected.model, "chosen");
  const workId = crypto.randomUUID();
  for (const kind of [undefined, "words", "notes"]) {
    const scope = kind ? { workId, kind } : undefined;
    const task = modelRequest(selected.id, "original", undefined, scope, true);
    await task.result;
    const { command, payload } = requests.at(-1);
    assert.equal(command, "run_model");
    assert.equal(payload.modelProfileId, selected.id);
    assert.equal(payload.conversation, scope);
    assert.equal(payload.enableThinking, true);
    assert.equal(payload.test, undefined);
    assert.equal(payload.profile, undefined);
    assert.equal(payload.key, undefined);
    await task.cancel();
    assert.deepEqual(requests.at(-1), { command: "cancel_model", payload: { requestId: payload.requestId } });
  }
  assert.throws(() => modelRequest("", "ignored"), /modelProfileId/);
  assert.throws(() => modelRequest(selected.id, "a\u0000b"), /rawIntent/);
});
