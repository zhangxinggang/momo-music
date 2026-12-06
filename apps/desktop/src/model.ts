import { Channel, invoke } from "@tauri-apps/api/core";
import { validateTurn, type RuntimeTurnInput } from "@momo/harness/contracts";
import { uid } from "@momo/music-core";
export interface Profile {
  id: string;
  name: string;
  apiProtocol: string;
  apiUrl: string;
  model: string;
}
export const blankProfile = (): Profile => ({
  id: uid(),
  name: "默认模型",
  apiProtocol: "openai",
  apiUrl: "https://api.deepseek.com/v1",
  model: "",
});
export type SavedProfile = Profile & { active: boolean };
export const profiles = () => invoke<SavedProfile[]>("list_profiles");
export const currentModel = (list: SavedProfile[]) => list.find(model => model.active) ?? list[0];
export const saveProfile = (profile: Profile, key: string) =>
  invoke("save_profile", { profile, key });
export type ModelOutput = { type: "waiting" | "thinking" | "reset" } | { type: "delta"; text: string };
export type MusicTask = "notes" | "words";
type Conversation = { workId: string; kind: MusicTask };
export type HistoryTurn = { prompt: string; reply: string; reason: string };
export type ModelHistory = Record<MusicTask, HistoryTurn[]>;
export type HistorySummary = Conversation & { title: string | null };
export const listModelConversations = () => invoke<HistorySummary[]>("list_model_conversations");
export const listModelHistory = (workId: string) => invoke<ModelHistory>("list_model_history", { workId });
export function modelRequest(
  modelProfileId: string, prompt: string, onOutput?: (event: ModelOutput) => void,
  conversation?: Conversation,
  enableThinking?: boolean,
  test?: { profile: Profile; key: string },
) {
  const sessionId = conversation?.workId ?? uid();
  const turnId = uid();
  const turn: RuntimeTurnInput = {
    sessionId,
    projectId: sessionId,
    turnId,
    idempotencyKey: turnId,
    agentId: "default",
    modeId: "ask",
    modelProfileId,
    rawIntent: prompt,
    displayInput: displayPrompt(prompt, conversation?.kind),
    permissionMode: "read-only",
    folderPaths: [],
    invocations: [],
    sourceRefs: [],
    resourceAgentAppIds: [],
  };
  validateTurn(turn);
  const output = new Channel<ModelOutput>(onOutput);
  return {
    result: invoke<string>("run_model", {
      requestId: turn.turnId, modelProfileId: turn.modelProfileId, prompt: turn.rawIntent,
      conversation, output, enableThinking, test,
    }),
    cancel: () => invoke("cancel_model", { requestId: turn.turnId }),
  };
}

export const testModel = (profile: Profile, key: string) =>
  modelRequest(profile.id, '返回 {"ok":true}', undefined, undefined, false, { profile, key });
export function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function musicPromptData(prompt: string): { intent?: string; scene?: string; durationSeconds?: number; retry?: boolean; draftOnly?: boolean;
  drawMode?: "state" | "waveform"; mode?: "polish-lyrics" | "lyric-score" } | undefined {
  const text = prompt.trimEnd();
  try {
    return JSON.parse(text.slice(text.lastIndexOf("\n") + 1)) ?? undefined;
  } catch {
    // Native messages without a music request are shown verbatim.
  }
}

export function displayPrompt(prompt: string, task?: MusicTask) {
  const request = musicPromptData(prompt);
  if (typeof request?.intent === "string") {
    const scene = typeof request.scene === "string" ? request.scene.trim() : "";
    return request.intent.trim() || (request.mode === "polish-lyrics" ? "完善歌词草稿"
      : request.mode === "lyric-score" ? "根据歌词生成曲谱" : task === "words" ? "根据旋律生成歌词"
      : typeof request.durationSeconds === "number" ? scene || (request.drawMode === "waveform" ? "根据音乐波形生成曲谱" : "根据状态曲线生成曲谱")
      : "根据画布上的曲线生成音符");
  }
  return prompt.trimEnd();
}
