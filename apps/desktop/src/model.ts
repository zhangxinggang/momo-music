import { Channel, invoke } from "@tauri-apps/api/core";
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
export const profiles = () => invoke<Profile[]>("list_profiles");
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
  profile: Profile, key: string, prompt: string, onOutput?: (event: ModelOutput) => void,
  conversation?: Conversation,
  enableThinking?: boolean,
) {
  const requestId = uid();
  const output = new Channel<ModelOutput>(onOutput);
  return {
    result: invoke<string>("run_model", { requestId, profile, key, prompt, conversation, output, enableThinking }),
    cancel: () => invoke("cancel_model", { requestId }),
  };
}
export function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function musicPromptData(prompt: string): { intent?: string; scene?: string; durationSeconds?: number; retry?: boolean; draftOnly?: boolean;
  mode?: "polish-lyrics" | "lyric-score" } | undefined {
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
      : typeof request.durationSeconds === "number" ? scene || "根据心情曲线生成曲谱" : "根据画布上的曲线生成音符");
  }
  return prompt.trimEnd();
}
