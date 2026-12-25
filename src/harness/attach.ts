import fs from "node:fs/promises";
import path from "node:path";
import type { BeforeToolCall, BeforeUserMessage } from "../agent/loop.js";
import { insideRoot } from "../agent/realpath.js";

/** 1回の入力で添付する合計の上限。read_file の結果の上限に合わせる */
const MAX_CHARS = 80_000;

/**
 * `@path` と `@"空白を含む path"`。直前が英数字や `/` のもの（メールアドレス、node_modules/@types）は拾わない。
 * 先読みにしているのは、`@a.txtと@b.txt` の2つ目も拾うため
 */
const MENTION = /(?<![A-Za-z0-9_.+\-/])@(?=(?:"([^"\n]+)"|(\S+)))/g;

/** 後ろに続いた句読点や日本語（`@a.txtを要約して`）を、長いほうから順に落とした候補 */
function candidates(token: string): string[] {
  const found = [token];
  for (let end = token.length - 1; end > 0; end--) {
    const rest = token.slice(end);
    // 拡張子の手前では切らない（無い a.ts.bak の代わりに a.ts を添付しない）
    // 日本語の名前も同じで、無い 設計メモ.md の代わりに 設計 を添付しない。次の @ から先は別の指定
    if (/^[A-Za-z0-9_\-/]|\.[\p{L}\p{N}_]/u.test(rest.split("@")[0])) continue;
    found.push(token.slice(0, end));
  }
  return found;
}

async function statOf(file: string) {
  try {
    return await fs.stat(file);
  } catch {
    return undefined;
  }
}

async function readHead(file: string): Promise<string> {
  const handle = await fs.open(file, "r");
  try {
    // UTF-8 は1文字最大4バイト。上限を超えたかが分かるぶんだけ読む
    const buffer = Buffer.alloc((MAX_CHARS + 1) * 4);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    return buffer.toString("utf-8", 0, length);
  } finally {
    await handle.close();
  }
}

/**
 * 入力の `@path` の中身を、文脈として足す。
 * 読んでよいかは read_file と同じ判定（gate）に聞く。添付を、権限やフックの抜け道にしない
 */
export function attachHook(
  workspace: string,
  gate: BeforeToolCall,
): BeforeUserMessage {
  const root = path.resolve(workspace);

  return async (text, signal) => {
    const blocks: string[] = [];
    const seen = new Set<string>();
    let room = MAX_CHARS;

    for (const [, quoted, bare] of text.matchAll(MENTION)) {
      let found: string | undefined;
      let stat: Awaited<ReturnType<typeof statOf>>;
      for (const name of quoted ? [quoted] : candidates(bare)) {
        stat = await statOf(path.resolve(root, name));
        if (stat) {
          found = name;
          break;
        }
      }
      // 無いものは、ただの文章（@someone など）とみなす
      if (found === undefined || !stat) continue;

      const file = path.resolve(root, found);
      if (seen.has(file)) continue;
      seen.add(file);

      const refuse = (why: string) =>
        blocks.push(`（@${found} は添付していません: ${why}）`);

      if (!insideRoot(root, file)) {
        refuse(`${workspace} の外です`);
        continue;
      }
      // ディレクトリや FIFO は読まない
      if (!stat.isFile()) {
        refuse("ファイルではありません");
        continue;
      }
      const verdict = await gate(
        {
          name: "read_file",
          arguments: JSON.stringify({ path: found }),
          toolCallId: "attach",
          messages: [],
        },
        signal,
      );
      if (verdict && verdict.kind !== "allow") {
        refuse(
          verdict.kind === "block" ? verdict.reason : "読むには承認が要ります",
        );
        continue;
      }
      if (room <= 0) {
        refuse("添付の合計の上限に達しました");
        continue;
      }

      let content: string;
      try {
        content = await readHead(file);
      } catch (error) {
        refuse((error as Error).message);
        continue;
      }
      if (content.includes("\u0000")) {
        refuse("バイナリです");
        continue;
      }
      const cut = content.length > room;
      const body = cut ? content.slice(0, room) : content;
      room -= body.length;
      blocks.push(
        `<file path="${found}">\n${body}\n</file>${cut ? "\n（長いので途中まで。続きは read_file で読んでください）" : ""}`,
      );
    }

    return blocks.length > 0 ? { context: blocks.join("\n\n") } : undefined;
  };
}
