import OpenAI from "openai";
import { parseTrimMode, type TrimMode } from "./agent/loop.js";
import { HOOK_EVENTS, type HookSet } from "./hooks/index.js";
import type { McpServerConfig } from "./mcp/index.js";
import { MODES, type PermissionSet } from "./permission/index.js";
import type { ToolFilter } from "./profile/filter.js";
import {
  type HookSource,
  loadSettings,
  type RuleSource,
  type Settings,
} from "./settings/index.js";
import { fingerprint, isTrusted, trustSubject } from "./settings/trust.js";

const {
  settings,
  files,
  sources,
  rules,
  hooks,
  mcp,
  toolAllows,
  excludeTools,
} = loadSettings();

/** 実際に読めた設定ファイル。起動時のバナーに出す */
export const SETTINGS_FILES = files;
/** 設定ファイル由来の権限ルール（出所つき）。hma config が出す */
export const SETTINGS_RULES: RuleSource[] = rules;
/** 同じくフック。どのファイルが刺したコマンドか */
export const SETTINGS_HOOKS: HookSource[] = hooks;

export const BASE_URL =
  process.env.LLM_BASE_URL ??
  settings.baseUrl ??
  "https://generativelanguage.googleapis.com/v1beta/openai/";
/** 鍵だけは設定ファイルから読まない。共有される場所に書く習慣を作らないため */
export const API_KEY =
  process.env.LLM_API_KEY ?? process.env.GEMINI_API_KEY ?? "";
export const MODEL =
  process.env.LLM_MODEL ?? settings.model ?? "gemini-3.5-flash-lite";
/** 打ち間違いを、run の途中ではなく起動した時点で止める */
function invalid(message: string): never {
  console.error(`\x1b[31m${message}\x1b[0m`);
  process.exit(2);
}

function count(name: string, raw: string | number): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    invalid(`${name} は0以上の整数: ${raw}`);
  }
  return value;
}

export const CONTEXT_LIMIT = count(
  "CONTEXT_LIMIT",
  process.env.CONTEXT_LIMIT ?? settings.contextLimit ?? 0,
);
export const TRIM: TrimMode = (() => {
  try {
    return parseTrimMode(process.env.TRIM ?? settings.trim ?? "none");
  } catch (error) {
    return invalid((error as Error).message);
  }
})();
export const PORT = count("PORT", process.env.PORT ?? settings.port ?? 3000);
export const APPROVAL = process.env.APPROVAL ?? settings.approval ?? "ask";
if (!MODES.includes(APPROVAL)) {
  invalid(`APPROVAL に不明な値: ${APPROVAL}（${MODES.join(" / ")}）`);
}
/** エージェントが触れる唯一の場所。相対パスは起動時の cwd から解決される */
export const WORKSPACE =
  process.env.WORKSPACE ?? settings.workspace ?? "sandbox";
export const PROFILE = process.env.PROFILE ?? settings.profile ?? "sandbox";
export const STREAM =
  process.env.STREAM !== undefined
    ? process.env.STREAM !== "0"
    : (settings.stream ?? true);
export const TELEMETRY = process.env.TELEMETRY ?? settings.telemetry ?? "none";
export const TELEMETRY_URL =
  process.env.TELEMETRY_URL ??
  settings.telemetryUrl ??
  "http://hma:hma@localhost:8123/?database=hma";
export const STORE = process.env.STORE ?? settings.store ?? "sqlite";
export const STORE_PATH =
  process.env.STORE_PATH ??
  settings.storePath ??
  (STORE === "sqlite" ? ".threads/agent.db" : ".threads");
/** `a,b` を名前の並びにする。空の指定は「絞らない」か「全部外す」か分からないので止める */
function names(name: string, raw: string): string[] {
  const list = raw
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  if (list.length === 0) invalid(`${name} が空です`);
  return list;
}

/** フラグ > 環境変数 > 設定ファイル。上が指定したリストは、下の同じリストを置き換える */
export function toolFilterFor(
  flags: { tools?: string; excludeTools?: string } = {},
): ToolFilter {
  const pick = (flag: string, env: string, raw?: string) => {
    if (raw !== undefined) return names(flag, raw);
    const value = process.env[env];
    return value === undefined ? undefined : names(env, value);
  };
  const allow = pick("--tools", "TOOLS", flags.tools);
  const exclude = pick("--exclude-tools", "EXCLUDE_TOOLS", flags.excludeTools);
  return {
    allow: allow ? [allow] : toolAllows,
    exclude: exclude ?? excludeTools,
  };
}
/**
 * .hma の中身のうち「緩める方向」のものだけ、初回に本人の確認を取る。
 * clone しただけのリポジトリのフックが、黙って自分の権限で走らないようにする
 */
export const TRUST_SUBJECT = trustSubject(hooks, rules, mcp);
export const TRUST_PRINT = fingerprint(TRUST_SUBJECT);
export const NEEDS_TRUST =
  (TRUST_SUBJECT.hooks.length > 0 ||
    TRUST_SUBJECT.rules.length > 0 ||
    TRUST_SUBJECT.mcp.length > 0) &&
  !isTrusted(TRUST_PRINT);

/** 信頼していないときは、締める方向（deny / ask）だけ残す */
export function permissionsFor(trusted: boolean): PermissionSet {
  const set: PermissionSet = {};
  for (const { action, rule, layer } of rules) {
    if (!trusted && layer !== "user" && action === "allow") continue;
    (set[action] ??= []).push(rule);
  }
  return set;
}

/** 設定ファイル由来の MCP サーバ（出所つき）。hma config が出す */
export const SETTINGS_MCP = mcp;

/** 信頼していないときは、本人の ~/.hma のサーバだけ起動する */
export function mcpServersFor(
  trusted: boolean,
): Record<string, McpServerConfig> {
  const servers: Record<string, McpServerConfig> = {};
  for (const entry of mcp) {
    if (!trusted && entry.layer !== "user") continue;
    servers[entry.name] = entry.config;
  }
  return servers;
}

/** 信頼していないときは、本人の ~/.hma のフックだけ走らせる */
export function hooksFor(trusted: boolean): HookSet {
  const set: HookSet = {};
  for (const event of HOOK_EVENTS) {
    const list = hooks
      .filter((h) => h.event === event && (trusted || h.layer === "user"))
      .map((h) => h.hook);
    if (list.length > 0) set[event] = list;
  }
  return set;
}

export type ConfigRow = { name: string; value: string; source: string };

/** 実効値がどこから来たかを、優先順位（フラグ > 環境変数 > ファイル > 既定）のまま説明する */
export function describeConfig(
  overrides: {
    workspace?: string;
    profile?: string;
    tools?: string;
    excludeTools?: string;
  } = {},
): ConfigRow[] {
  const from = (env: string, key: keyof Settings): string =>
    process.env[env] !== undefined
      ? `環境変数 ${env}`
      : (sources[key] ?? "既定");

  const row = (
    name: string,
    key: keyof Settings,
    value: unknown,
    override?: string,
  ): ConfigRow => ({
    name,
    value: String(value),
    source: override !== undefined ? "フラグ" : from(name, key),
  });

  const filter = toolFilterFor(overrides);

  return [
    row("LLM_MODEL", "model", MODEL),
    row("LLM_BASE_URL", "baseUrl", BASE_URL),
    {
      name: "GEMINI_API_KEY",
      value: API_KEY ? "（設定済み）" : "（未設定）",
      source: API_KEY ? "環境変数" : "既定",
    },
    row("PROFILE", "profile", overrides.profile ?? PROFILE, overrides.profile),
    row(
      "WORKSPACE",
      "workspace",
      overrides.workspace ?? WORKSPACE,
      overrides.workspace,
    ),
    row("APPROVAL", "approval", APPROVAL),
    row(
      "TOOLS",
      "tools",
      filter.allow.length === 0
        ? "（全部）"
        : filter.allow.map((l) => l.join(",") || "（なし）").join(" かつ "),
      overrides.tools,
    ),
    row(
      "EXCLUDE_TOOLS",
      "excludeTools",
      filter.exclude.join(",") || "（なし）",
      overrides.excludeTools,
    ),
    row("TRIM", "trim", TRIM),
    row("CONTEXT_LIMIT", "contextLimit", CONTEXT_LIMIT),
    row("STREAM", "stream", STREAM),
    row("PORT", "port", PORT),
    row("STORE", "store", STORE),
    row("STORE_PATH", "storePath", STORE_PATH),
    row("TELEMETRY", "telemetry", TELEMETRY),
    row("TELEMETRY_URL", "telemetryUrl", TELEMETRY_URL),
  ];
}

export function createClient(): OpenAI {
  if (!API_KEY) {
    console.error("GEMINI_API_KEY が設定されていません。");
    console.error("https://aistudio.google.com/apikey で取得して:");
    console.error("  export GEMINI_API_KEY=...");
    process.exit(1);
  }
  return new OpenAI({
    apiKey: API_KEY,
    baseURL: BASE_URL,
    maxRetries: 0,
    timeout: 120_000,
  });
}
