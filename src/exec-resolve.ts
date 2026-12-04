import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import path from "node:path";

export interface ResolvedCommand {
  file: string;
  args: string[];
}

const NODE_SCRIPT_EXT = /\.(?:mjs|cjs|js)$/i;
const WIN_NATIVE_EXT = /\.(?:exe|com)$/i;
const WIN_BATCH_EXT = /\.(?:cmd|bat)$/i;

/**
 * 判断目标文件是否为带有 Node shebang（如 `#!/usr/bin/env node` 或 `#!.../node.exe`）的脚本文件。
 */
function isNodeShebangFile(candidate: string): boolean {
  let fd: number | undefined;
  try {
    if (!statSync(candidate).isFile()) return false;
    fd = openSync(candidate, "r");
    const buf = Buffer.alloc(160);
    const bytes = readSync(fd, buf, 0, buf.length, 0);
    if (bytes < 2 || buf[0] !== 0x23 || buf[1] !== 0x21) return false;
    const firstLine = buf.subarray(0, bytes).toString("utf8").split(/\r?\n/, 1)[0] ?? "";
    return /\bnode(?:\.exe)?\b/i.test(firstLine);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // 忽略关闭异常
      }
    }
  }
}

/**
 * 在 Windows 下按 PATH 目录顺序查找裸命令名，确保测试注入在 PATH 前列的脚本不会被跳过而穿透到系统真二进制。
 */
function findOnWindowsPath(name: string, env: NodeJS.ProcessEnv): string | undefined {
  const rawPath = env.PATH ?? env.Path ?? process.env.PATH ?? process.env.Path ?? "";
  for (const entry of rawPath.split(path.delimiter)) {
    const dir = entry.trim().replace(/^"(.*)"$/, "$1");
    if (!dir) continue;
    const hasExt = path.extname(name) !== "";
    const candidates = hasExt
      ? [path.join(dir, name)]
      : [
          path.join(dir, `${name}.exe`),
          path.join(dir, `${name}.com`),
          path.join(dir, `${name}.cmd`),
          path.join(dir, `${name}.bat`),
          path.join(dir, `${name}.mjs`),
          path.join(dir, `${name}.cjs`),
          path.join(dir, `${name}.js`),
          path.join(dir, name),
        ];
    for (const candidate of candidates) {
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // 忽略不可访问的目录项
      }
    }
  }
  return undefined;
}

/**
 * 将跨平台可执行目标统一归一化为可直接无 Shell 调用的命令与参数：
 * 1. `.mjs`/`.cjs`/`.js` 脚本及无后缀 Node shebang 脚本直接交由 `process.execPath` 执行，避免 Windows `EFTYPE`；
 * 2. Windows 下裸命令按 PATH 顺序优先匹配，防止跳过前置测试桩穿透调用系统真实 `agy.exe`；
 * 3. `.cmd`/`.bat` 批处理在 Windows 下通过 `cmd.exe /d /s /c` 安全包装，避免 Node `EINVAL`。
 */
export function resolveExecutable(
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): ResolvedCommand {
  let target = file;
  const isBareCommand = !file.includes("/") && !file.includes("\\");
  if (process.platform === "win32" && isBareCommand) {
    const found = findOnWindowsPath(file, env);
    if (found) target = found;
  }

  if (NODE_SCRIPT_EXT.test(target)) {
    return { file: process.execPath, args: [target, ...args] };
  }

  if (process.platform === "win32") {
    if (WIN_BATCH_EXT.test(target)) {
      const comspec = env.ComSpec || process.env.ComSpec || "cmd.exe";
      return { file: comspec, args: ["/d", "/s", "/c", target, ...args] };
    }
    if (!WIN_NATIVE_EXT.test(target) && isNodeShebangFile(target)) {
      return { file: process.execPath, args: [target, ...args] };
    }
  }

  return { file: target, args };
}
