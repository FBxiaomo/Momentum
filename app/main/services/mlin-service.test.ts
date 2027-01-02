import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildMlinSystemPromptSection,
  getMlinConfigPath,
  getMlinWorkspaceDir,
  isMlinWorkspace,
  isScheduleDue,
  MlinService,
} from "./mlin-service";
import type { MlinSchedule } from "../../shared/mlin";

describe("MlinService", () => {
  let tempHome = "";
  let prevHome: string | undefined;

  beforeEach(() => {
    prevHome = process.env.MOMENTUM_HOME;
    tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-mlin-test-"));
    process.env.MOMENTUM_HOME = tempHome;
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.MOMENTUM_HOME;
    else process.env.MOMENTUM_HOME = prevHome;
    fs.rmSync(tempHome, { recursive: true, force: true });
  });

  it("初始化专属工作区与 AGENTS.md，并准确识别 Mlin 工作区路径", () => {
    const service = new MlinService();
    const workspace = service.ensureWorkspace();
    expect(workspace).toBe(getMlinWorkspaceDir());
    expect(fs.existsSync(path.join(workspace, "AGENTS.md"))).toBe(true);
    expect(isMlinWorkspace(workspace)).toBe(true);
    expect(isMlinWorkspace(path.join(tempHome, "other-project"))).toBe(false);
  });

  it("持久化人设、规则与主会话绑定，并注入到系统提示词中", () => {
    const service = new MlinService();
    service.updateConfig({
      name: "Mlin Pro",
      persona: "你是高效的数据分析助理。",
      rules: "- 始终用要点列出结论。",
    });
    service.setPrimarySessionId("session-mlin-001");

    expect(fs.existsSync(getMlinConfigPath())).toBe(true);

    // 重新构造实例验证磁盘持久化
    const reloaded = new MlinService();
    expect(reloaded.getPrimarySessionId()).toBe("session-mlin-001");
    expect(reloaded.getConfig().name).toBe("Mlin Pro");

    const promptSection = buildMlinSystemPromptSection();
    expect(promptSection).toContain("Mlin Pro");
    expect(promptSection).toContain("你是高效的数据分析助理。");
    expect(promptSection).toContain("始终用要点列出结论。");

    reloaded.resetPrimarySession();
    expect(reloaded.getPrimarySessionId()).toBeNull();
  });

  it("isScheduleDue 正确判断间隔任务与每日定时任务的到期状态", () => {
    const baseMs = new Date(2026, 5, 10, 8, 30, 0).getTime();
    const intervalTask: MlinSchedule = {
      id: "s1",
      title: "每小时巡检",
      prompt: "检查状态",
      kind: "interval",
      intervalMinutes: 60,
      enabled: true,
      notifyWechat: false,
      createdAt: baseMs,
    };
    expect(isScheduleDue(intervalTask, baseMs + 59 * 60_000)).toBe(false);
    expect(isScheduleDue(intervalTask, baseMs + 60 * 60_000)).toBe(true);

    const dailyTask: MlinSchedule = {
      id: "s2",
      title: "每日晨报",
      prompt: "总结待办",
      kind: "daily",
      dailyTime: "09:00",
      enabled: true,
      notifyWechat: true,
      createdAt: baseMs, // 08:30 创建
    };
    const at0859 = new Date(2026, 5, 10, 8, 59, 0).getTime();
    const at0900 = new Date(2026, 5, 10, 9, 0, 0).getTime();
    const at0905 = new Date(2026, 5, 10, 9, 5, 0).getTime();
    expect(isScheduleDue(dailyTask, at0859)).toBe(false);
    expect(isScheduleDue(dailyTask, at0900)).toBe(true);
    // 当天已执行过则不再重复触发
    expect(isScheduleDue({ ...dailyTask, lastRunAt: at0900 }, at0905)).toBe(false);
    // 次日 09:00 再次到期
    const nextDay0900 = new Date(2026, 5, 11, 9, 0, 0).getTime();
    expect(isScheduleDue({ ...dailyTask, lastRunAt: at0900 }, nextDay0900)).toBe(true);
  });

  it("定时任务执行成功后记录摘要，仅向明确确认的收件人发送固定状态", async () => {
    const executeScheduledPrompt = vi.fn(async (_prompt: string) => "今日共有 3 项待办已完成。");
    const targetKey = "a".repeat(64);
    const notifyWechat = vi.fn(async (_key: string, _notice: "completed" | "failed") => "accepted" as const);
    let clock = new Date(2026, 5, 10, 8, 0, 0).getTime();

    const service = new MlinService({
      executeScheduledPrompt,
      notifyWechat,
      resolveWechatTarget: (key) => key === targetKey ? { key, label: "mas…ked" } : undefined,
      listWechatTargets: () => [{ key: targetKey, label: "mas…ked" }],
      now: () => clock,
    });
    service.addSchedule({
      title: "每日晨报",
      prompt: "汇总今日待办",
      kind: "daily",
      dailyTime: "09:00",
      enabled: true,
      notifyWechat: true,
      wechatNotifyTarget: targetKey,
    });

    // 08:50 未到期
    clock = new Date(2026, 5, 10, 8, 50, 0).getTime();
    await service.tickSchedules();
    expect(executeScheduledPrompt).not.toHaveBeenCalled();

    // 09:01 到期触发
    clock = new Date(2026, 5, 10, 9, 1, 0).getTime();
    await service.tickSchedules();
    expect(executeScheduledPrompt).toHaveBeenCalledTimes(1);
    expect(executeScheduledPrompt.mock.calls[0]?.[0]).toContain("每日晨报");
    expect(notifyWechat).toHaveBeenCalledExactlyOnceWith(targetKey, "completed");
    expect(JSON.stringify(notifyWechat.mock.calls)).not.toContain("今日共有");
    expect(service.getStatus().notificationFeedback).toMatchObject({ outcome: "accepted" });

    const updated = service.getConfig().schedules[0]!;
    expect(updated.lastStatus).toBe("success");
    expect(updated.lastRunAt).toBe(clock);
    expect(updated.lastSummary).toContain("今日共有 3 项待办已完成。");
    expect(updated.wechatNotify).toEqual({ targetKey, content: "fixed_status" });
  });

  it("一次性任务只自动执行一次，重启后保留所选目标会话及执行记录", async () => {
    const start = Date.UTC(2026, 11, 11, 9);
    let clock = start;
    const target = { projectId: "project-a", sessionId: "session-42" };
    const executeScheduledPrompt = vi.fn(async () => "已完成");
    const deps = { now: () => clock, executeScheduledPrompt };
    const service = new MlinService(deps);
    service.addSchedule({ kind: "once", runAt: start + 60_000, title: "检查进度", prompt: "汇报进度", enabled: true, notifyWechat: false, target });
    await service.tickSchedules();
    expect(executeScheduledPrompt).not.toHaveBeenCalled();
    clock += 60_000;
    await service.tickSchedules();
    const reloaded = new MlinService(deps);
    await reloaded.tickSchedules();
    expect(executeScheduledPrompt).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("汇报进度"), target);
    expect(reloaded.getConfig().schedules[0]).toMatchObject({ enabled: false, target, lastStatus: "success" });
  });
});
