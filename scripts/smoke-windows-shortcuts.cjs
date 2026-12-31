// Windows: node scripts/smoke-windows-shortcuts.cjs
// Compile only the shortcut branches of the locked app-builder-lib templates.
// No real installer, registry, Explorer, application processes or shell folders.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { getMakeNsisPath, getNsisPluginsPath } = require("app-builder-lib/out/toolsets/windows");
const { NsisScriptGenerator } = require("app-builder-lib/out/targets/nsis/nsisScriptGenerator");
const { nsisTemplatesDir } = require("app-builder-lib/out/targets/nsis/nsisUtil");
const { build } = require("../package.json");

function fragment(file, start, end) {
  const source = fs.readFileSync(path.join(nsisTemplatesDir, file), "utf8");
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Review electron-builder template ${file}`);
  return source.slice(from, to);
}

async function run() {
  assert.equal(process.platform, "win32");
  assert.equal(build.nsis.oneClick, false);
  assert.equal(build.nsis.allowToChangeInstallationDirectory, true);
  assert.equal(build.appId, "com.momentum.app");
  assert.equal(build.productName, "Momentum");
  assert.equal(build.nsis.shortcutName ?? build.productName, "Momentum");
  assert.notEqual(build.nsis.createDesktopShortcut, "always");
  // The hook must follow page generation and precede both shortcut decisions.
  const order = fragment("installer.nsi", '!include "assistedInstaller.nsh"', '!include "installUtil.nsh"');
  assert.match(order, /!insertmacro customHeader/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-shortcuts-"));
  const nsis = await getMakeNsisPath();
  const header = new NsisScriptGenerator();
  header.addPluginDir("x86-unicode", path.join(await getNsisPluginsPath(), "x86-unicode"));
  header.include(path.join(nsisTemplatesDir, "include", "StdUtils.nsh"));
  header.flags(["updated", "no-desktop-shortcut", "keep-shortcuts", "remove", "customize"]);
  header.include(path.resolve(__dirname, "..", build.nsis.include));

  // v1.7.0 and v1.8.0 both record KeepShortcuts=true, ShortcutName=Momentum.
  const decide = fragment("installSection.nsh", "Var /GLOBAL keepShortcuts", "!insertmacro uninstallOldVersion");
  const forward = fragment("include/installUtil.nsh", "!insertMacro setIsTryToKeepShortcuts", "${if} ${isDeleteAppData}");
  const remove = fragment("uninstaller.nsh", "${ifNot} ${isKeepShortcuts}", "# refresh the desktop");
  const create = ["cleanupOldMenuDirectory", "createMenuDirectory", "addStartMenuLink", "addDesktopLink"]
    .map(name => fragment("include/installer.nsh", "!macro " + name, "!macroend") + "!macroend").join("\n");
  const script = `
Unicode true
RequestExecutionLevel user
SilentInstall silent
OutFile fixture.exe
!include LogicLib.nsh
!define allowToChangeInstallationDirectory
!define APP_DESCRIPTION "Momentum"
${header.build()}
!ifmacrodef customHeader
  !insertmacro customHeader
!endif
${fragment("include/installUtil.nsh", "Var /GLOBAL isTryToKeepShortcuts", "!macroend")}!macroend
${create.replace(/System::Call .*SHChangeNotify.*/, "")}
Var appExe
Var oldDesktopLink
Var newDesktopLink
Var oldStartMenuLink
Var newStartMenuLink
Var oldMenuDirectory
Section
  StrCpy $appExe "$EXEDIR\\Momentum.exe"
  StrCpy $oldDesktopLink "$EXEDIR\\Desktop.lnk"
  StrCpy $newDesktopLink "$oldDesktopLink"
  StrCpy $oldStartMenuLink "$EXEDIR\\Start.lnk"
  StrCpy $newStartMenuLink "$oldStartMenuLink"
  \${if} \${isCustomize}
    CreateShortCut "$oldDesktopLink" "$appExe" "--profile custom" "$EXEDIR\\custom.ico" 0 "" "" "My shortcut"
    SetErrorLevel 0
    Quit
  \${endIf}
  \${if} \${isRemove}
    FileOpen $8 "$EXEDIR\\remove.txt" w
    FileWrite $8 "remove|"
    ${remove.replace(/ReadRegStr .+MenuDirectory/, 'StrCpy $R1 ""')}
    FileClose $8
    SetErrorLevel 0
    Quit
  \${endIf}
  StrCpy $0 "/currentuser"
  ${decide.replace(/ReadRegStr .+KeepShortcuts/, 'ReadINIStr $R1 "$EXEDIR\\old.ini" App KeepShortcuts')}
  ${forward.replace(/!insertmacro readReg .+KeepShortcuts/, 'ReadINIStr $R5 "$EXEDIR\\old.ini" App KeepShortcuts')}
  FileOpen $8 "$EXEDIR\\events.txt" w
  FileWrite $8 "$keepShortcuts|$0|"
  \${if} \${FileExists} "$EXEDIR\\old.ini"
    ExecWait '"$EXEPATH" --remove $0 --updated' $1
    StrCmp $1 0 +2
    Abort
  \${endIf}
  !insertmacro addStartMenuLink $keepShortcuts
  !insertmacro addDesktopLink $keepShortcuts
  FileClose $8
SectionEnd
`.replace(/WinShell::(\w+).*/g, 'FileWrite $8 "$1|"').replaceAll("$SMPROGRAMS", "$EXEDIR");
  assert.doesNotMatch(script, /\$(DESKTOP|SMPROGRAMS)|WinShell::|RegStr|System::Call/i);
  execFileSync(nsis.path, ["-INPUTCHARSET", "UTF8", "-XUnicode true", "-V2", "-"],
    { cwd: dir, input: script, env: { ...process.env, ...nsis.env } });
  const file = name => path.join(dir, name);
  const start = (...args) => {
    fs.writeFileSync(file("remove.txt"), "");
    execFileSync(file("fixture.exe"), args, { cwd: dir, windowsHide: true, timeout: 10000 });
    return fs.readFileSync(file("remove.txt"), "utf8") +
      (args.includes("--remove") ? "" : fs.readFileSync(file("events.txt"), "utf8"));
  };
  const desktop = file("Desktop.lnk");
  const menu = file("Start.lnk");
  const created = "false|/currentuser|SetLnkAUMI|SetLnkAUMI|";
  const removed = "remove|UninstAppUserModelId|UninstShortcut|UninstShortcut|";
  const preserved = "remove|true|/currentuser --keep-shortcuts|";
  assert.equal(start(), created);
  assert.ok(fs.existsSync(desktop) && fs.existsSync(menu));

  fs.writeFileSync(file("old.ini"), "[App]\r\nKeepShortcuts=true\r\n");
  assert.equal(start(), removed + created, "missing target EXE (new location)");
  fs.writeFileSync(file("Momentum.exe"), "previous version");
  const standard = fs.readFileSync(desktop);
  start("--customize");
  const original = fs.readFileSync(desktop);
  assert.notDeepEqual(original, standard);
  const originalMenu = fs.readFileSync(menu);
  const modified = new Date("2020-01-01T00:00:00Z");
  fs.utimesSync(desktop, modified, modified);
  assert.equal(start(), preserved);
  assert.deepEqual(fs.readFileSync(desktop), original);
  assert.deepEqual(fs.readFileSync(menu), originalMenu);
  assert.equal(fs.statSync(desktop).mtimeMs, modified.getTime());
  fs.renameSync(desktop, file("Personal.lnk"));
  fs.unlinkSync(menu);
  for (const args of [[], ["--updated"]]) {
    assert.equal(start(...args), preserved);
    assert.ok(!fs.existsSync(desktop) && !fs.existsSync(menu));
  }
  fs.writeFileSync(file("old.ini"), "[App]\r\n");
  assert.equal(start(), removed + created, "old uninstaller without KeepShortcuts");
  assert.equal(start("--remove"), removed);
  assert.ok(!fs.existsSync(desktop) && !fs.existsSync(menu));
  assert.deepEqual(fs.readFileSync(file("Personal.lnk")), original);
  console.log("Passed Windows shortcut upgrade fixture", dir);
}

run().catch(error => { console.error(error); process.exitCode = 1; });
