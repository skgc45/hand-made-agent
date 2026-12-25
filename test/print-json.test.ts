import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { EventType } from "@ag-ui/core";
import type { Sessions } from "../src/session/index.js";
import { PrintTransport } from "../src/transport/print.js";

describe("--mode json", () => {
  it("イベントを1行1 JSON で出し、エラーは終了コード1", async () => {
    const events = [
      { type: EventType.RUN_STARTED, threadId: "t", runId: "r" },
      { type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m", delta: "a\nb" },
      { type: EventType.RUN_ERROR, message: "失敗" },
    ];
    const sessions = {
      async *run() {
        yield* events;
      },
    } as unknown as Sessions;

    let out = "";
    const original = process.stdout.write.bind(process.stdout);
    // テストランナー自身の出力（Buffer）は通す
    const write = mock.method(process.stdout, "write", (chunk: unknown) => {
      if (typeof chunk !== "string") return original(chunk as Uint8Array);
      out += chunk;
      return true;
    });
    const transport = new PrintTransport("t", "q", "json");
    try {
      await transport.start(sessions);
    } finally {
      write.mock.restore();
    }

    assert.deepEqual(
      out
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line)),
      events,
    );
    assert.equal(transport.exitCode, 1);
  });
});
