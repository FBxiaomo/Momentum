import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { GitMergeService } from "./git-merge-service";
import { mergeAiModelInfo, proposeMergeText } from "./git-merge-ai";

const run = promisify(execFile);

it("takes a real conflict from Git, proposes offline, validates an explicitly accepted draft, and runs a synthetic project test without touching either branch", async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "momentum-merge-ai-e2e-"));
  const repo = path.join(temp, "fixture"), qa = path.join(temp, "test-run");
  const file = "features.json";
  try {
    await fs.mkdir(repo); await fs.mkdir(qa);
    const git = async (...args: string[]) => (await run("git", ["-c", "core.fsmonitor=false", "-c", "core.autocrlf=false", ...args], { cwd: repo, encoding: "utf8", windowsHide: true })).stdout.trim();
    const base = '{"layout":false,"input":false}\n', ours = '{"layout":true,"input":false}\n', theirs = '{"layout":false,"input":true}\n', combined = '{"layout":true,"input":true}\n';
    const fixtureTest = "const assert=require('node:assert/strict');const test=require('node:test');const f=require('./features.json');test('layout remains enabled',()=>assert.equal(f.layout,true));test('input remains enabled',()=>assert.equal(f.input,true));";
    const put = (contents: string) => fs.writeFile(path.join(repo, file), contents);
    const commit = async (label: string) => { await git("add", "--", file, "features.test.cjs"); await git("commit", "-qm", label); };
    await git("init", "-q", "-b", "main"); await git("config", "user.email", "qa@example.invalid"); await git("config", "user.name", "QA"); await git("config", "commit.gpgSign", "false"); await git("config", "core.hooksPath", path.join(temp, "no-hooks"));
    await fs.writeFile(path.join(repo, "features.test.cjs"), fixtureTest); await put(base); await commit("base");
    await git("switch", "-qc", "topic"); await put(theirs); await commit("input");
    const sourceHead = await git("rev-parse", "HEAD"); await git("switch", "-q", "main"); await put(ours); await commit("layout");
    const targetHead = await git("rev-parse", "HEAD");
    const merge = new GitMergeService(path.join(temp, "state"), () => undefined, () => false);
    const draft = await merge.start(repo, await merge.preview(repo, "topic", "main"));
    expect(draft.unresolved).toEqual([file]);
    const runtime = await ModelRuntime.create({authPath: path.join(temp, "auth.json"), modelsPath:null, allowModelNetwork:false});
    const provider = fauxProvider({provider:"qa-merge", models:[{id:"fixture"}], tokensPerSecond:0});
    provider.setResponses([(context) => {
      const message = context.messages.at(-1);
      expect(message?.role === "user" && typeof message.content === "string" ? JSON.parse(message.content) : null).toEqual({path:file,base,target:ours,source:theirs});
      return fauxAssistantMessage(JSON.stringify({text:combined,summary:"Keep both flags enabled.",risks:[]}));
    }]);
    runtime.registerNativeProvider(provider.provider); await runtime.refresh({allowNetwork:false});
    const backend = {runtime,model:runtime.getModel("qa-merge", "fixture")!, revision:"fixture", isCurrent:()=>true};
    const proposal = await proposeMergeText({backend, expected:mergeAiModelInfo(backend),path:file,language:"en",check:()=>{},read:()=>merge.conflict(repo,draft.id,file),signal:new AbortController().signal});
    expect((await merge.getDraft(repo,draft.id)).unresolved).toEqual([file]);
    await merge.resolve(repo,draft.id,file,"manual",proposal.text);
    expect(await merge.validate(repo,draft.id)).toMatchObject({complete:true,passed:true,scope:"git-diff-check"});
    const approved = (await merge.conflict(repo,draft.id,file)).result;
    expect(approved).toBe(combined);
    // The only executed code is this known fixture test. The proposed JSON is input
    // data, not code to execute. No application script, credentials or dependency install.
    await fs.writeFile(path.join(qa,"features.test.cjs"),fixtureTest);
    const runTests = () => run(process.execPath, ["--test","--test-reporter=tap","features.test.cjs"], {cwd:qa,windowsHide:true,encoding:"utf8",timeout:20_000});
    await fs.writeFile(path.join(qa,file),ours);
    await expect(runTests()).rejects.toMatchObject({code:1,stdout:expect.stringContaining("not ok 2")});
    await fs.writeFile(path.join(qa,file),approved!);
    expect((await runTests()).stdout).toMatch(/# pass 2\b/);
    expect(await git("rev-parse","main")).toBe(targetHead); expect(await git("rev-parse","topic")).toBe(sourceHead);
    expect(await fs.readFile(path.join(repo,file),"utf8")).toBe(ours); expect(await git("status","--porcelain")).toBe("");
    await merge.cancel(repo,draft.id);
  } finally {
    if (path.dirname(temp) === os.tmpdir() && path.basename(temp).startsWith("momentum-merge-ai-e2e-")) await fs.rm(temp,{recursive:true,force:true});
  }
}, 90_000);
