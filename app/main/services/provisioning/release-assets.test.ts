import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

const guide = path.resolve("scripts/release-download-guide.cjs");
it.each(["1.8.0", "1.8.0-rc.4"])("validates single-edition desktop artifacts for %s", version => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-release-"));
  const dist = path.join(cwd, "dist-electron");
  const channel = version.includes("-rc.") ? "rc" : "latest";
  const write = (name: string, data = "fixture") => fs.writeFileSync(path.join(dist, name), data);
  const run = () => execFileSync(process.execPath, [guide], {
    cwd, stdio: "pipe", env: { ...process.env, GITHUB_REF_NAME: "v" + version,
      GITHUB_REPOSITORY: "FBxiaomo/Momentum", CHANGELOG_NOTES: "Fixture changelog" },
  });
  try {
    fs.mkdirSync(dist);
    for (const arch of ["x64", "arm64"]) {
      for (const ext of ["exe", "zip", "exe.blockmap"]) write("Momentum-windows-" + arch + "." + ext);
      for (const ext of ["dmg", "zip", "dmg.blockmap", "zip.blockmap"]) write("Momentum-macOS-" + arch + "." + ext);
      write("Momentum-linux-" + arch + ".tar.gz");
      write("Momentum-linux-" + (arch === "x64" ? "amd64" : arch) + ".deb");
      write("Momentum-linux-" + (arch === "x64" ? "x86_64" : arch) + ".AppImage");
    }
    const manifest = (target: string) => "version: " + version + "\npath: " + target + "\n";
    write(channel + ".yml", manifest("Momentum-windows-x64.exe"));
    write(channel + "-mac.yml", manifest("Momentum-macOS-arm64.zip"));
    write(channel + "-linux.yml", manifest("Momentum-linux-x86_64.AppImage"));
    expect(fs.readdirSync(dist)).toHaveLength(23);
    run();
    const notes = fs.readFileSync(path.join(cwd, "release-notes.md"), "utf8");
    expect(notes.match(/\/releases\/download\//g)).toHaveLength(14);
    expect(notes).not.toContain("Momentum-Lite-");
    expect(notes).toContain("Fixture changelog");
    write("Momentum-Lite-windows-x64.exe");
    expect(run).toThrow(/Unexpected release asset/);
    fs.unlinkSync(path.join(dist, "Momentum-Lite-windows-x64.exe"));
    write(channel + ".yml", manifest("Momentum-macOS-arm64.zip"));
    expect(run).toThrow(/Invalid legacy update manifest/);
    write(channel + ".yml", manifest("Momentum-windows-x64.exe"));
    write("Momentum-windows-arm64.exe.blockmap", "");
    expect(run).toThrow(/Missing or empty release asset/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
