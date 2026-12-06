import { parseLyricLines, parseModelResult } from "@momo/music-core";
import { lyricSpace } from "./manual-notation";
import { displayPrompt, musicPromptData, type HistoryTurn, type MusicTask } from "./model";

export type StudioTurn = {
  prompt: string;
  state: "working" | "done" | "error" | "cancelled";
  status: string;
  body?: string;
  openScore?: boolean;
};

function lyricText(words: { text: string }[]) {
  return words.map(({ text }, index) => (index ? lyricSpace(words[index - 1].text, text) : "") + text).join("");
}

export function scoreReply(noteCount: number, interpretation = "") {
  return {
    status: "曲谱已生成",
    body: interpretation || `已生成 ${noteCount} 个音符。`,
  };
}

function presentHistory(turn: HistoryTurn, task: MusicTask): StudioTurn {
  const prompt = displayPrompt(turn.prompt, task);
  if (turn.reason === "aborted") return { prompt, state: "cancelled", status: "已停止生成" };
  if (turn.reason && turn.reason !== "completed")
    return { prompt, state: "error", status: "本轮生成未完成" };

  try {
    if (task === "words") {
      let body: string;
      try {
        body = parseLyricLines(turn.reply).join("\n");
      } catch {
        const { words } = parseModelResult(turn.reply, "words");
        body = lyricText(words.filter((word: { text?: unknown } | null) => typeof word?.text === "string"));
      }
      if (body.trim()) return { prompt, state: "done", status: "歌词已生成", body };
    } else {
      try {
        const key = musicPromptData(turn.prompt)?.mode === "lyric-score" ? "phrases" : "sections";
        const result = parseModelResult(turn.reply, key);
        const interpretation = result.interpretation;
        if (result[key].length && typeof interpretation === "string" && interpretation.trim())
          return { prompt, state: "done", status: "曲谱已生成", body: interpretation.trim() };
      } catch {
        const { notes } = parseModelResult(turn.reply, "notes");
        if (notes.length) return { prompt, state: "done", ...scoreReply(notes.length) };
      }
    }
  } catch {
    // Legacy logs can contain incomplete structured replies.
  }
  return { prompt, state: "error", status: "本轮没有可用的生成结果" };
}

export function presentHistoryTurns(history: HistoryTurn[], task: MusicTask): StudioTurn[] {
  const turns: StudioTurn[] = [];
  for (const entry of history) {
    const request = musicPromptData(entry.prompt);
    if (task === "words" && request?.draftOnly === true) continue;
    const turn = presentHistory(entry, task);
    const previous = turns.at(-1);
    if (request?.retry === true && previous?.state === "error" && previous.prompt === turn.prompt)
      turns.pop();
    turns.push(turn);
  }
  return turns;
}
