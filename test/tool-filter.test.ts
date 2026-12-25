import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createMcpToolset, TOOL_SEARCH } from "../src/mcp/index.js";
import type { ToolFilter } from "../src/profile/filter.js";
import { buildProfile } from "../src/runtime.js";

const source = (name: string, deferred: boolean) => ({
  server: "notes",
  tool: { name, inputSchema: { type: "object", properties: {} } },
  deferred,
  call: async () => `ok ${name}`,
});

function build(filter: ToolFilter, deferred = false) {
  const mcp = createMcpToolset([
    source("add", deferred),
    source("list", deferred),
  ]);
  return buildProfile(
    { trusted: true, skills: [], commands: [], mcp },
    { profile: "coding", workspace: ".", toolFilter: filter },
  ).profile;
}

const names = (profile: ReturnType<typeof build>) =>
  profile.toolset.tools.flatMap((t) =>
    t.type === "function" ? [t.function.name] : [],
  );

describe("ツールの絞り込み", () => {
  it("許可リストにあるものだけ載せ、ほかは呼ばれても実行しない", async () => {
    const profile = build({ allow: [["read_file", "grep"]], exclude: [] });
    assert.deepEqual(names(profile).sort(), ["grep", "read_file"]);
    for (const name of ["bash", "delegate", "mcp__notes__add"]) {
      assert.match(
        await profile.toolset.execute(name, { command: "true" }),
        /使えるツールに入っていません/,
      );
    }
    assert.doesNotMatch(profile.system, /delegate/);
  });

  it("除外は * が使え、許可より強い", () => {
    const profile = build({
      allow: [["*"]],
      exclude: ["bash", "mcp__notes__*"],
    });
    assert.ok(names(profile).includes("read_file"));
    assert.ok(names(profile).includes("delegate"));
    assert.ok(!names(profile).includes("bash"));
    assert.ok(!names(profile).some((n) => n.startsWith("mcp__")));
  });

  it("片方だけ外したサブエージェントは system でも勧めない", () => {
    const { system } = build({ allow: [], exclude: ["delegate"] });
    assert.match(system, /explore に任せる/);
    assert.doesNotMatch(system, /delegate に任せる/);
  });

  it("許可リストを重ねると共通部分になる", () => {
    const profile = build({
      allow: [
        ["read_file", "grep"],
        ["grep", "bash"],
      ],
      exclude: [],
    });
    assert.deepEqual(names(profile), ["grep"]);
  });

  it("遅延公開は、使えるものだけが tool_search に出る", async () => {
    const profile = build({ allow: [["mcp__notes__list"]], exclude: [] }, true);
    assert.deepEqual(names(profile), [TOOL_SEARCH]);
    const found = await profile.toolset.execute(TOOL_SEARCH, {
      query: "notes",
    });
    assert.match(found, /mcp__notes__list/);
    assert.doesNotMatch(found, /mcp__notes__add/);
  });
});
