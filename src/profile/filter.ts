import { TOOL_SEARCH } from "../mcp/index.js";
import type { Profile } from "./index.js";

export type ToolFilter = {
  /** 許可リスト。複数あれば、すべてに当たるものだけ残す。空なら絞らない */
  allow: string[][];
  exclude: string[];
};

/** `*` だけが任意の文字列に当たる。ほかは書いたまま比べる */
function matches(pattern: string, name: string): boolean {
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${source.join(".*")}$`).test(name);
}

export function isToolAllowed(filter: ToolFilter, name: string): boolean {
  const hit = (list: string[]) => list.some((p) => matches(p, name));
  if (hit(filter.exclude)) return false;
  // tool_search は遅延公開のツールへの入口。名指しで除外されない限り残す。
  // 使えるツールが1つも隠れていなければ、そもそも生えない
  if (name === TOOL_SEARCH) return true;
  return filter.allow.every(hit);
}

/** どのツールにも当たらない指定。打ち間違いの除外は、黙っていると効かないまま通る */
export function unknownPatterns(filter: ToolFilter, names: string[]) {
  return [...new Set([...filter.allow.flat(), ...filter.exclude])].filter(
    (pattern) => !names.some((name) => matches(pattern, name)),
  );
}

/** 絞った道具は載せないだけでなく、名前を直接呼ばれても実行しない */
export function withToolFilter(profile: Profile, filter: ToolFilter): Profile {
  if (filter.allow.length === 0 && filter.exclude.length === 0) return profile;

  return {
    ...profile,
    toolset: {
      get tools() {
        return profile.toolset.tools.filter(
          (tool) =>
            tool.type === "function" &&
            isToolAllowed(filter, tool.function.name),
        );
      },
      drain: profile.toolset.drain,
      execute: (name, input, signal) =>
        isToolAllowed(filter, name)
          ? profile.toolset.execute(name, input, signal)
          : Promise.resolve(`エラー: ${name} は使えるツールに入っていません`),
    },
  };
}
