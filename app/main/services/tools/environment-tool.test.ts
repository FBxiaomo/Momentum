import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { environmentToolInternals } from "./environment-tool";

describe("受管理环境变量", () => {
  it("shell 值按字面量转义，不能闭合引号注入命令", () => {
    expect(environmentToolInternals.shellLiteral("a'b; $(touch x)")).toBe("'a'\"'\"'b; $(touch x)'");
    expect(environmentToolInternals.parseManagedEnvironment(
      `export SAFE=${environmentToolInternals.shellLiteral("a'b; $(touch x)")}\nsource /tmp/evil\n`,
    )).toEqual({ SAFE: "a'b; $(touch x)" });
  });

  it("更新同名项且保留注释和其他变量", () => {
    const input = "# keep\nA=old\nB=value\n";
    expect(environmentToolInternals.updateKeyValue(input, "A", "new", (k, v) => `${k}=${v}`))
      .toBe("# keep\nB=value\nA=new\n");
  });

  it("移除变量不影响其他内容", () => {
    expect(environmentToolInternals.updateKeyValue("A=1\nB=2\n", "A", undefined, (k, v) => `${k}=${v}`))
      .toBe("B=2\n");
  });

  it("用户级持久化拒绝自动代码加载变量，但允许常用开发路径变量", () => {
    expect(environmentToolInternals.isDeniedUserVariable("NODE_OPTIONS")).toBe(true);
    expect(environmentToolInternals.isDeniedUserVariable("dyld_insert_libraries")).toBe(true);
    expect(environmentToolInternals.isDeniedUserVariable("PATH")).toBe(false);
    expect(environmentToolInternals.isDeniedUserVariable("JAVA_HOME")).toBe(false);
  });

  it("迁移时只移除旧 Momentum shell 加载块", () => {
    const input = [
      "export KEEP=1",
      "# >>> Momentum managed environment >>>",
      '[ -f "$HOME/.momentum/environment.sh" ] && . "$HOME/.momentum/environment.sh"',
      "# <<< Momentum managed environment <<<",
      "alias ll='ls -l'",
      "",
    ].join("\n");
    expect(environmentToolInternals.stripLegacyManagedHook(input)).toBe("export KEEP=1\nalias ll='ls -l'\n");
  });

  it("reuses the parsed file, reopens to check access and invalidates on replacement or deletion", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-environment-"));
    vi.stubEnv("MOMENTUM_HOME", root);
    vi.resetModules();
    try {
      const { readManagedEnvironment } = await import("./environment-tool");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      expect(readManagedEnvironment()).toEqual({});
      expect(warn).not.toHaveBeenCalled();

      const file = path.join(root, "environment.sh");
      fs.writeFileSync(file, "export KEY='first'\r\nexport BROKEN=PRIVATE_FIXTURE\r\n");
      const read = vi.spyOn(fs, "readFileSync");
      const values = readManagedEnvironment();
      expect(values).toEqual({ KEY: "first" });
      values.KEY = "changed by caller";
      expect(readManagedEnvironment()).toEqual({ KEY: "first" });
      expect(read).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("解析异常"));
      expect(JSON.stringify(warn.mock.calls)).not.toContain("PRIVATE_FIXTURE");

      const openSync = fs.openSync;
      vi.spyOn(fs, "openSync").mockImplementation((target, ...args) => {
        if (target === file) throw Object.assign(new Error("PRIVATE_FIXTURE"), { code: "EACCES" });
        return openSync(target, ...args);
      });
      expect(readManagedEnvironment()).toEqual({});
      expect(readManagedEnvironment()).toEqual({});
      expect(warn).toHaveBeenLastCalledWith(expect.stringContaining("权限不足（EACCES）"));
      expect(warn).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(warn.mock.calls)).not.toContain("PRIVATE_FIXTURE");
      vi.mocked(fs.openSync).mockRestore();

      const replacement = path.join(root, "next.sh");
      fs.writeFileSync(replacement, "export KEY='second'\n");
      fs.renameSync(replacement, file);
      expect(readManagedEnvironment()).toEqual({ KEY: "second" });
      fs.unlinkSync(file);
      expect(readManagedEnvironment()).toEqual({});
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
