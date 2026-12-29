const fs = require("node:fs");
const path = require("node:path");
const { finished } = require("node:stream/promises");
const { ZipArchive } = require("archiver");

async function main() {
  const [arch] = process.argv.slice(2);
  if (!["x64", "arm64"].includes(arch)) throw new Error("Expected a Windows x64 or arm64 architecture");
  // The main installer no longer stages Git/Node; prepare them explicitly for the Lite component archive.
  await require("./prepare-windows-runtime.cjs").prepareWindowsRuntime(arch);
  await require("./prepare-windows-toolchain.cjs").prepareWindowsToolchain(arch);
  const staged = path.resolve("temp", "runtime-resources", "windows", arch);
  const output = path.resolve("dist-electron", `Momentum-Lite-component-windows-${arch}.zip`);
  const runtimeFiles = ["manifest.json", "portable-git.7z.exe", "7za.exe", "NOTICE.txt", "7zip-LICENSE.txt", "7zip-README.txt"];
  const archive = new ZipArchive({ zlib: { level: 6 } });
  const file = fs.createWriteStream(output);
  archive.on("error", error => file.destroy(error));
  archive.on("warning", error => file.destroy(error));
  archive.pipe(file);
  const closed = finished(file);
  for (const name of runtimeFiles) archive.file(path.join(staged, name), { name: `windows-runtime/${name}` });
  archive.directory(path.join(staged, "toolchain"), "windows-toolchain");
  archive.directory(path.join(staged, "mxc-sdk"), "windows-mxc");
  await Promise.all([archive.finalize(), closed]);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
