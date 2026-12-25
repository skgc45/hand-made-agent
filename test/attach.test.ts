import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { createHooks } from "../src/harness/index.js";
import type { PermissionSet } from "../src/permission/index.js";
import { coding } from "../src/profile/coding.js";

const base = fs.mkdtempSync(path.join(os.tmpdir(), "hma-attach-"));
const root = path.join(base, "ws");
fs.mkdirSync(path.join(root, "dir"), { recursive: true });
fs.writeFileSync(path.join(root, "a.txt"), "中身A");
fs.writeFileSync(path.join(root, "b c.txt"), "中身BC");
fs.writeFileSync(path.join(root, ".env"), "SECRET=1");
fs.writeFileSync(path.join(root, "big.txt"), "x".repeat(100_000));
fs.writeFileSync(path.join(base, "out.txt"), "外の中身");
fs.symlinkSync(path.join(base, "out.txt"), path.join(root, "link.txt"));
after(() => fs.rmSync(base, { recursive: true, force: true }));

async function attach(text: string, rules: PermissionSet = {}) {
  const hooks = createHooks({
    profile: coding(root),
    trusted: false,
    approval: "ask",
    rules,
    hooks: {},
    commands: [{ name: "x", body: "@a.txt を見て", source: "test" }],
  });
  return await hooks.beforeUserMessage?.(text);
}

describe("@path の添付", () => {
  it("中身を文脈に足す。日本語や句読点が続いても拾う", async () => {
    const result = await attach('@a.txtと@"b c.txt"を要約して');
    assert.match(result?.context ?? "", /<file path="a.txt">\n中身A\n/);
    assert.match(result?.context ?? "", /中身BC/);
    assert.equal(result?.replace, undefined);
  });

  it("無いファイルとメールアドレスは、何もしない", async () => {
    assert.equal(await attach("@someone へ。foo@a.txt"), undefined);
    assert.equal(await attach("@a.txt.bak と x@a.txt"), undefined);
  });

  it("拡張子まで書いた無いファイルの代わりに、短い名前を添付しない", async () => {
    fs.writeFileSync(path.join(root, "設計"), "別の中身");
    assert.equal(await attach("@設計メモ.md"), undefined);
    assert.equal(await attach("@設計.本番"), undefined);
    const both = await attach("@a.txtと@big.txt");
    assert.match(both?.context ?? "", /path="a.txt"[\s\S]*path="big.txt"/);
  });

  it("workspace の外は、リンク経由でも添付しない", async () => {
    for (const text of ["@../out.txt", "@link.txt"]) {
      const context = (await attach(text))?.context ?? "";
      assert.match(context, /添付していません/);
      assert.doesNotMatch(context, /外の中身/);
    }
  });

  it("read_file の deny と ask は添付にも効く", async () => {
    for (const rules of [
      { deny: ["read_file(.env)"] },
      { ask: ["read_file(.env)"] },
    ]) {
      const context = (await attach("@.env", rules))?.context ?? "";
      assert.match(context, /添付していません/);
      assert.doesNotMatch(context, /SECRET/);
    }
  });

  it("ディレクトリは断り、長いファイルは途中で切る", async () => {
    assert.match(
      (await attach("@dir"))?.context ?? "",
      /ファイルではありません/,
    );
    const context = (await attach("@big.txt"))?.context ?? "";
    assert.ok(context.length < 81_000);
    assert.match(context, /途中まで/);
  });

  it("コマンドの本文の @path は添付しない", async () => {
    const result = await attach("/x");
    assert.equal(result?.replace, "@a.txt を見て");
    assert.equal(result?.context, undefined);
  });
});
