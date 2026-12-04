import { execFileSync } from "node:child_process";
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import path from "node:path";

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

const NODE_SCRIPT_EXT = /\.(?:mjs|cjs|js)$/i;
const WIN_NATIVE_EXT = /\.(?:exe|com)$/i;
const WIN_BATCH_EXT = /\.(?:cmd|bat)$/i;

/**
 * 检查目标文件是否为带 Node shebang 的脚本文件，以支持 Windows 下无后缀测试桩或跨平台脚本直接运行。
 */
function isNodeShebangFile(candidate) {
  let fd;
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
 * 在 Windows 下按 PATH 目录顺序解析裸命令，避免跳过前置目录中的测试脚本而穿透调用系统真实 agy.exe。
 */
function findOnWindowsPath(name, env) {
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
        // 忽略不可访问目录
      }
    }
  }
  return undefined;
}

/**
 * 解析 agy 可执行命令与参数，优先读取 AGY_PATH 并兼容 Windows 脚本与批处理调用。
 */
export function resolveAgyCommand(args, env = process.env) {
  let target = env.AGY_PATH || "agy";
  const isBareCommand = !target.includes("/") && !target.includes("\\");
  if (process.platform === "win32" && isBareCommand) {
    const found = findOnWindowsPath(target, env);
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

/** Standalone relay capability parser; ids are opaque and come only from agy models. */
export function parseModels(output) {
  const seen = new Set();
  const models = [];
  for (const line of output.split("\n")) {
    const [id, name] = line
      .split("\t")
      .map((column) => column.trim().replace(/\s*\(current\)$/, ""));
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const suffix = /\(([^)]*)\)\s*$/.exec(name);
    const tier = suffix?.[1].trim().toLowerCase();
    const effort = EFFORTS.includes(tier) || tier === "thinking" ? tier : null;
    const head = effort ? name.slice(0, suffix.index).trim() : name;
    const words = head.split(/\s+/);
    const versionIndex = words.findIndex((word) => /^\d+(?:\.\d+)*$/.test(word));
    const version = versionIndex < 0 ? [] : words.splice(versionIndex, 1)[0].split(".").map(Number);
    models.push({ id, name, effort, family: words.join("-").toLowerCase(), version });
  }
  return models;
}

export function resolveModel(requestedModel, requestedEffort, models) {
  if (!requestedModel) {
    if (requestedEffort)
      throw new Error("--effort requires --model; the inherited model is unknown");
    return { model: null, effort: null };
  }
  const exact = models.find((model) => model.id === requestedModel);
  const labels = models.filter((model) => model.name === requestedModel);
  const fixed = exact || (labels.length === 1 ? labels[0] : null);
  if (fixed) {
    if (requestedEffort && fixed.effort !== requestedEffort) {
      throw new Error(
        `--model "${requestedModel}" fixes its listed variant; --effort "${requestedEffort}" conflicts. ` +
          "Select the desired listed variant or use a family selector.",
      );
    }
    return { model: fixed.id, effort: fixed.effort };
  }
  if (labels.length > 1)
    throw new Error(`ambiguous model label "${requestedModel}"; use its listed ID`);
  const selector =
    /^([a-z0-9-]+)@(latest|\d+(?:\.\d+)*)(?:-(low|medium|high|xhigh|max|thinking))?$/i.exec(
      requestedModel,
    );
  if (!selector) throw new Error(`model "${requestedModel}" is not in the current agy inventory`);
  const [, family, version, selectorEffort] = selector;
  if (requestedEffort && selectorEffort && requestedEffort !== selectorEffort.toLowerCase()) {
    throw new Error("--effort conflicts with the effort in --model's family selector");
  }
  const effort = requestedEffort || selectorEffort?.toLowerCase();
  const order = ["medium", "high", "low", "xhigh", "max", "thinking", null];
  const candidates = models
    .filter(
      (model) =>
        model.family === family.toLowerCase() &&
        (version.toLowerCase() === "latest" || model.version.join(".") === version) &&
        (!effort || model.effort === effort),
    )
    .sort((a, b) => {
      for (let i = 0; i < Math.max(a.version.length, b.version.length); i++) {
        const difference = (b.version[i] || 0) - (a.version[i] || 0);
        if (difference) return difference;
      }
      return order.indexOf(a.effort) - order.indexOf(b.effort) || a.id.localeCompare(b.id);
    });
  const selected = candidates[0];
  if (!selected)
    throw new Error(
      `no listed variant satisfies "${requestedModel}"${effort ? ` at effort "${effort}"` : ""}`,
    );
  return { model: selected.id, effort: selected.effort };
}

export function selectModel(opts, timeoutMs) {
  if (!opts.model && !opts.effort) return { model: null, effort: null };
  const resolved = resolveAgyCommand(["models"]);
  const listing = execFileSync(resolved.file, resolved.args, {
    cwd: opts.cd,
    timeout: Math.min(timeoutMs, 10_000),
    killSignal: "SIGKILL",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  const models = parseModels(listing.toString());
  if (!models.length)
    throw new Error("agy models returned no readable inventory; no task was dispatched");
  return resolveModel(opts.model, opts.effort, models);
}
