import fs from "node:fs/promises";
import path from "node:path";
import type OpenAI from "openai";
import type { Entry } from "../agent/loop.js";
import { copyToClipboard } from "./clipboard.js";

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ESCAPES[c]);

function textOf(message: OpenAI.ChatCompletionMessageParam): string {
  const { content } = message;
  if (typeof content === "string") return content;
  if (!content) return "";
  return content
    .map((part) => (part.type === "text" ? part.text : `[${part.type}]`))
    .join("\n");
}

const pre = (text: string) => `<pre>${escapeHtml(text)}</pre>`;
const folded = (summary: string, body: string) =>
  `<details><summary>${escapeHtml(summary)}</summary>${pre(body)}</details>`;

function renderMessage(
  message: OpenAI.ChatCompletionMessageParam,
  toolNames: Map<string, string>,
): string {
  const text = textOf(message);
  if (message.role === "tool") {
    const name = toolNames.get(message.tool_call_id) ?? "tool";
    return folded(`${name} の結果`, text);
  }

  const parts = text ? [pre(text)] : [];
  if (message.role === "assistant") {
    for (const call of message.tool_calls ?? []) {
      if (call.type !== "function") continue;
      toolNames.set(call.id, call.function.name);
      parts.push(
        folded(`${call.function.name} を呼び出し`, call.function.arguments),
      );
    }
  }
  return `<section class="${escapeHtml(message.role)}"><h2>${escapeHtml(message.role)}</h2>${parts.join("")}</section>`;
}

/**
 * 追記ログから1枚の HTML を作る。compact / trim の前の発言もログに残っているので、
 * message を順に並べ、history は「ここで畳んだ」の印だけにする。
 * 中身はモデルやツールが書いた文字列なので全部エスケープし、CSP でも外への読み込みを止める
 */
export function toHtml(threadId: string, entries: Entry[]): string {
  const toolNames = new Map<string, string>();
  const body: string[] = [];
  for (const entry of entries) {
    if (entry.kind === "message") {
      body.push(renderMessage(entry.message, toolNames));
    } else if (entry.kind === "history") {
      body.push(
        folded(
          "ここでモデルに渡す履歴を畳んだ（以前の発言は上に残る）",
          entry.summaryText,
        ),
      );
    }
  }

  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>hma ${escapeHtml(threadId)}</title>
<style>
body { max-width: 52rem; margin: 2rem auto; padding: 0 1rem; font-family: sans-serif; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; }
h1 { font-size: 1.2rem; }
h2 { font-size: .85rem; color: #666; margin: 0; }
section, details { margin: 1rem 0; }
section.user { background: #f0f4ff; padding: .5rem 1rem; }
summary { cursor: pointer; color: #666; }
</style>
</head>
<body>
<h1>thread ${escapeHtml(threadId)}</h1>
${body.join("\n")}
</body>
</html>
`;
}

/** 書いたファイルの絶対パスを返す。会話には秘密が混ざりうるので、新しく作るときは本人だけが読める */
export async function exportThread(
  threadId: string,
  entries: Entry[],
  out?: string,
): Promise<string> {
  if (!entries.some((e) => e.kind === "message")) {
    throw new Error(`thread ${threadId} に書き出す履歴がありません`);
  }
  const file = path.resolve(out || `hma-${threadId}.html`);
  await fs.writeFile(file, toHtml(threadId, entries), { mode: 0o600 });
  return file;
}

/** 本文のある直近のアシスタント発言。ツール呼び出しだけの発言は飛ばす */
export function lastAssistantText(entries: Entry[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.kind !== "message" || entry.message.role !== "assistant")
      continue;
    const text = textOf(entry.message);
    if (text) return text;
  }
  return undefined;
}

export type LocalCommand = { name: "export" | "copy"; arg: string };

/** 組み込みの /export と /copy。モデルには渡さないので、同じ名前の .hma コマンドより先に取る */
export function parseLocalCommand(input: string): LocalCommand | undefined {
  const match = /^\/(export|copy)(?:\s+([\s\S]*))?$/.exec(input.trim());
  if (!match) return undefined;
  const arg = (match[2] ?? "").trim().replace(/^(["'])(.*)\1$/, "$2");
  return { name: match[1] as LocalCommand["name"], arg };
}

/** 端末に出す1行を返す */
export async function runLocalCommand(
  command: LocalCommand,
  threadId: string,
  entries: Entry[],
  copy: typeof copyToClipboard = copyToClipboard,
): Promise<string> {
  if (command.name === "export") {
    const file = await exportThread(threadId, entries, command.arg);
    return `${file} に書き出しました。共有する前に、秘密が混ざっていないか確かめてください`;
  }
  const text = lastAssistantText(entries);
  if (text === undefined) return "コピーする発言がまだありません";
  const used = await copy(text);
  return used
    ? `直近の発言をコピーしました（${text.length} 文字、${used}）`
    : "クリップボードに書けませんでした（pbcopy / wl-copy / xclip / xsel / clip.exe のどれかが要ります）";
}
