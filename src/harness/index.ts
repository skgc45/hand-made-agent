import { composeAfter, composeBefore, composeUser } from "../agent/compose.js";
import type {
  AfterToolCall,
  BeforeToolCall,
  BeforeUserMessage,
} from "../agent/loop.js";
import { type Command, commandHook, compactHook } from "../commands/index.js";
import type { HookSet } from "../hooks/index.js";
import type { PermissionSet } from "../permission/index.js";
import { createPermissions } from "../permission/index.js";
import type { Profile } from "../profile/index.js";
import { mergePermissions, saveAllowRule } from "../settings/index.js";
import { saveTrusted } from "../settings/trust.js";
import { type Skill, skillHook } from "../skills/index.js";
import { type AskFn, approvalHook } from "./approval.js";
import { attachHook } from "./attach.js";
import {
  onStop,
  postToolUse,
  preToolUse,
  userPromptSubmit,
} from "./external.js";
import { readBeforeEdit, truncateResult } from "./files.js";

export type HarnessOptions = {
  profile: Profile;
  /** 入力を待てる transport だけが渡す。無ければ承認は Interrupt になる */
  ask?: AskFn;
  /** .hma の中身を本人が承認したか。[s]ave で信頼を追随させるかに使う */
  trusted: boolean;
  /** APPROVAL のモード。ルールに展開して権限に混ぜる */
  approval: string;
  /** 設定ファイル由来のルール。信頼していなければ緩める方向は落としてから渡す */
  rules: PermissionSet;
  /** 設定ファイル由来のフック。信頼していなければ本人の ~/.hma の分だけ渡す */
  hooks: HookSet;
  /** スラッシュコマンド。入力を本文に差し替える */
  commands?: Command[];
  /** /skill:名前 で本文に差し替えるスキル */
  skills?: Skill[];
};

export type Hooks = {
  beforeToolCall?: BeforeToolCall;
  afterToolCall?: AfterToolCall;
  beforeUserMessage?: BeforeUserMessage;
  /** 止まろうとしたときに1 run に1回だけ呼ばれる。続ける文言を返す */
  onStop?: () => Promise<string[]>;
};

function toolNames(profile: Profile): string[] {
  const names = profile.toolset.tools
    .filter((tool) => tool.type === "function")
    .map((tool) => tool.function.name);
  // 遅延公開で後から tools に入るツールも、plan で止める対象に入れる
  return [...new Set([...names, ...Object.keys(profile.kinds)])];
}

/**
 * モードは専用の判定を足さず、ルールに展開して渡す。
 * どのツールが何をするかを知っているのはプロファイルだけ
 */
export function modeRules(profile: Profile, mode: string): PermissionSet {
  const names = toolNames(profile);

  // 種類の分からないツールは read 扱いしない。増えたときに止まる側へ倒す
  if (mode === "plan") {
    return { deny: names.filter((name) => profile.kinds[name] !== "read") };
  }
  if (mode === "acceptEdits") {
    return { allow: names.filter((name) => profile.kinds[name] === "edit") };
  }
  return {};
}

/**
 * 外から生えたツールは、プロファイルが知らない。
 * サーバが readOnlyHint を申告しなかったものは既定で聞く（allow を書けば外せる）
 */
export function mcpRules(profile: Profile): PermissionSet {
  return {
    ask: toolNames(profile).filter(
      (name) => name.startsWith("mcp__") && profile.kinds[name] !== "read",
    ),
  };
}

/** ツール実行に挿すものを1箇所で束ねる。増えていくのはこの配列 */
export function createHooks({
  profile,
  ask,
  trusted,
  approval,
  rules,
  hooks,
  commands = [],
  skills = [],
}: HarnessOptions): Hooks {
  const permissions = createPermissions(
    mergePermissions(
      profile.permissions,
      mcpRules(profile),
      rules,
      modeRules(profile, approval),
    ),
    approval,
    profile.workspace,
  );
  const files = readBeforeEdit(profile.workspace);

  // 本人が [s]ave したぶんで指紋が変わる。信頼している間だけ追随させる
  const save = trusted
    ? (rule: string) => saveTrusted(() => saveAllowRule(rule))
    : saveAllowRule;

  return {
    // 外部フックが先。block も allow もフックの言い分が権限ルールより強い
    beforeToolCall: composeBefore([
      preToolUse(hooks.PreToolUse ?? [], profile.workspace),
      // 承認より先に見る。読んでいないファイルは、許可しても書かせない
      files.before,
      approvalHook(permissions, ask, save),
    ]),
    // 切ってからフックに渡す。モデルが見るものとフックが見るものを揃える
    afterToolCall: composeAfter([
      files.after,
      truncateResult(),
      postToolUse(hooks.PostToolUse ?? [], profile.workspace),
    ]),
    // 組み込みの /compact を先頭に置き、生の入力を見せる。
    // `.hma/commands/compact.md` があっても展開前のここで検出するので食われない。
    // composeUser は compact を検出しても即座には返さず、外部フックの block は最後まで効く
    beforeUserMessage: composeUser([
      compactHook(),
      // 展開より先に置き、本人が打った文の @path だけを添付する（コマンドやスキルの本文は見ない）
      attachHook(
        profile.workspace,
        composeBefore([
          preToolUse(hooks.PreToolUse ?? [], profile.workspace),
          approvalHook(permissions),
        ]) as BeforeToolCall,
      ),
      commandHook(commands),
      skillHook(skills),
      userPromptSubmit(hooks.UserPromptSubmit ?? []),
    ]),
    onStop: onStop(hooks.Stop ?? []),
  };
}
