import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { Entry } from "../src/agent/loop.js";
import {
  exportThread,
  parseLocalCommand,
  runLocalCommand,
  toHtml,
} from "../src/export/index.js";

const entries: Entry[] = [
  {
    kind: "message",
    message: { role: "user", content: "<script>x()</script>" },
  },
  {
    kind: "message",
    message: {
      role: "assistant",
      content: "答えです",
      tool_calls: [
        {
          id: "c1",
          type: "function",
          function: { name: "read_file", arguments: '{"path":"a"}' },
        },
      ],
    },
  },
  {
    kind: "message",
    message: { role: "tool", tool_call_id: "c1", content: "</pre><img>" },
  },
  { kind: "history", messages: [], summaryText: "要約" },
  { kind: "message", message: { role: "assistant", content: null } },
];

describe("/export と /copy", () => {
  it("中身をエスケープし、畳む前の発言とツールの往復を残す", () => {
    const html = toHtml("t", entries);
    assert.ok(!html.includes("<script>"));
    assert.ok(!html.includes("<img>"));
    assert.ok(html.includes("&lt;script&gt;"));
    assert.ok(html.includes("答えです"));
    assert.ok(html.includes("read_file の結果"));
    assert.ok(html.includes("要約"));
  });

  it("指定した先に書く。履歴が無ければ書かない", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "hma-export-"));
    const out = path.join(dir, "a b.html");
    assert.equal(await exportThread("t", entries, out), out);
    assert.match(await fs.readFile(out, "utf8"), /答えです/);
    const none = path.join(dir, "none.html");
    await assert.rejects(exportThread("t", [], none));
    await assert.rejects(fs.stat(none));
    await fs.rm(dir, { recursive: true });
  });

  it("本文のある直近のアシスタント発言をコピーする", async () => {
    const copied: string[] = [];
    await runLocalCommand(
      { name: "copy", arg: "" },
      "t",
      entries,
      async (t) => {
        copied.push(t);
        return "fake";
      },
    );
    assert.deepEqual(copied, ["答えです"]);
  });

  it("組み込みの2つだけを取る", () => {
    assert.deepEqual(parseLocalCommand('/export "a b.html"'), {
      name: "export",
      arg: "a b.html",
    });
    assert.deepEqual(parseLocalCommand("/copy"), { name: "copy", arg: "" });
    assert.equal(parseLocalCommand("/exports"), undefined);
    assert.equal(parseLocalCommand("copy して"), undefined);
  });
});
