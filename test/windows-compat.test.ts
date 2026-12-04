import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertWithinRoots, canonical, PathNotAllowedError } from "../src/egress.js";
import { rootInsideState } from "../src/confine.js";
import { sweepStaleLogs } from "../src/runner.js";

describe("Windows & cross-platform compatibility", () => {
  it("resolves non-existent paths under drive/fs root without drifting to process.cwd()", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "agy-win-canon-"));
    try {
      const target = path.join(dir, "missing-parent", "file.ts");
      const resolved = canonical(target);
      expect(resolved.endsWith(path.join("missing-parent", "file.ts"))).toBe(true);
      expect(() => assertWithinRoots([target], [dir])).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles forward-slash and drive-case variations on win32", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "agy-win-slash-"));
    try {
      const forward = path.join(dir, "sub", "a.ts").replaceAll("\\", "/");
      const rootVariant =
        process.platform === "win32"
          ? dir[0] === dir[0]?.toUpperCase()
            ? dir[0].toLowerCase() + dir.slice(1)
            : dir[0]!.toUpperCase() + dir.slice(1)
          : dir;
      expect(() => assertWithinRoots([forward], [rootVariant])).not.toThrow();

      const outside = path.join(path.dirname(dir), "other-outside-dir", "b.ts");
      expect(() => assertWithinRoots([outside], [dir])).toThrow(PathNotAllowedError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not misclassify sibling drives or absolute paths as strictlyInside", () => {
    const a = mkdtempSync(path.join(tmpdir(), "agy-state-a-"));
    const b = mkdtempSync(path.join(tmpdir(), "agy-state-b-"));
    try {
      expect(rootInsideState([a], [b])).toBe(false);
    } finally {
      rmSync(a, { recursive: true, force: true });
      rmSync(b, { recursive: true, force: true });
    }
  });

  it("sweeps stale log directories even when process.getuid is unavailable (win32)", () => {
    const tempRoot = mkdtempSync(path.join(tmpdir(), "agy-sweep-test-"));
    try {
      // PID 999999999 不存在，应当被自动清理
      const deadDir = path.join(tempRoot, "antigravity-mcp-999999999-abc");
      const liveDir = path.join(tempRoot, `antigravity-mcp-${process.pid}-live`);
      mkdirSync(deadDir);
      writeFileSync(path.join(deadDir, "run.log"), "stale");
      mkdirSync(liveDir);
      writeFileSync(path.join(liveDir, "run.log"), "active");

      sweepStaleLogs(tempRoot);

      expect(existsSync(deadDir)).toBe(false);
      expect(existsSync(liveDir)).toBe(true);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
