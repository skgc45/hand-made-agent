import { spawn } from "node:child_process";
import { safeEnv } from "../agent/env.js";

type Candidate = [command: string, args: string[]];

function candidates(platform: NodeJS.Platform): Candidate[] {
  if (platform === "darwin") return [["pbcopy", []]];
  if (platform === "win32") return [["clip.exe", []]];
  return [
    ["wl-copy", []],
    ["xclip", ["-selection", "clipboard"]],
    ["xsel", ["--clipboard", "--input"]],
    // WSL
    ["clip.exe", []],
  ];
}

function pipeTo([command, args]: Candidate, text: string): Promise<boolean> {
  return new Promise((resolve) => {
    // xclip などは裏に残るので、出力をつなぐと終わりを待ち続ける
    const child = spawn(command, args, {
      stdio: ["pipe", "ignore", "ignore"],
      env: safeEnv(),
    });
    child.on("error", () => resolve(false));
    child.on("exit", (code) => resolve(code === 0));
    child.stdin.on("error", () => {});
    // clip.exe は BOM つき UTF-16LE でないと日本語が化ける
    child.stdin.end(
      command === "clip.exe" ? Buffer.from(`\ufeff${text}`, "utf16le") : text,
    );
  });
}

/** 使えた命令の名前を返す。どれも使えなければ undefined */
export async function copyToClipboard(
  text: string,
  platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
  for (const candidate of candidates(platform)) {
    if (await pipeTo(candidate, text)) return candidate[0];
  }
  return undefined;
}
