import { afterEach, describe, expect, it, vi } from "vitest";
import { desktopAudience, isSessionInUse, isSessionOpenElsewhere, removeDesktopSessions, removeMobileConnection, setDesktopSessions, setMobileView } from "./session-visibility";

afterEach(() => { removeDesktopSessions(1); removeDesktopSessions(2); removeMobileConnection("device", "c1"); removeMobileConnection("device", "c2"); vi.useRealTimers(); });

describe("session ownership during reclaim", () => {
  it("保留后台广播归属，按最后一次切走的时间和其他端的查看状态保护会话", () => {
    vi.useFakeTimers();
    const inUse = () => isSessionInUse("a", Date.now() - 60_000);
    setDesktopSessions(1, ["a", "b"], undefined, undefined, "a");
    vi.advanceTimersByTime(90_000);
    expect(inUse()).toBe(true);
    setDesktopSessions(1, ["a", "b"], undefined, undefined, "b");
    vi.advanceTimersByTime(59_999);
    expect(inUse()).toBe(true);
    setDesktopSessions(1, ["a", "b"], undefined, undefined, null);
    vi.advanceTimersByTime(1);
    expect(inUse()).toBe(false);
    expect(isSessionOpenElsewhere("a")).toBe(true);
    expect(desktopAudience("a")).toEqual(new Set([1]));
    setDesktopSessions(2, ["a"], undefined, undefined, "a");
    expect(inUse()).toBe(true);
    removeDesktopSessions(2);
    setMobileView("device", "one", "a", "c1", 1);
    expect(inUse()).toBe(true);
    vi.advanceTimersByTime(45_001);
    expect(inUse()).toBe(false);
  });
  it("retains a session open in another valid window, including a minimized window", () => {
    let valid = true;
    setDesktopSessions(1, ["a", "b"], () => valid);
    setDesktopSessions(2, ["b"]);
    expect(isSessionOpenElsewhere("a")).toBe(true);
    valid = false;
    expect(isSessionOpenElsewhere("a")).toBe(false);
    expect(isSessionOpenElsewhere("b")).toBe(true);
    removeDesktopSessions(2);
    expect(isSessionOpenElsewhere("b")).toBe(false);
  });
  it("releases only disappeared sessions after switching projects or closing a window", () => {
    const seen: string[] = [];
    const release = (id: string) => seen.push(id + ":" + isSessionOpenElsewhere(id));
    setDesktopSessions(1, ["a", "b", "b", "c"]);
    setDesktopSessions(2, ["b"]);
    setDesktopSessions(1, ["c", "d"], undefined, release);
    removeDesktopSessions(1, release);
    expect(seen).toEqual(["a:false", "b:true", "c:false", "d:false"]);
  });
  it("expires disconnected mobile viewers and keeps independent pages separate", () => {
    vi.useFakeTimers();
    setMobileView("device", "one", "a", "c1", 1);
    setMobileView("device", "two", "a", "c1", 2);
    setMobileView("device", "one", null, "c1", 3);
    setMobileView("device", "one", "a", "c1", 1);
    expect(isSessionOpenElsewhere("a")).toBe(true);
    setMobileView("device", "two", null, "c1", 4);
    expect(isSessionOpenElsewhere("a")).toBe(false);
    setMobileView("device", "two", "b", "c2", 1);
    removeMobileConnection("device", "c1");
    expect(isSessionOpenElsewhere("b")).toBe(true);
    vi.advanceTimersByTime(45_001);
    expect(isSessionOpenElsewhere("b")).toBe(false);
  });
});
