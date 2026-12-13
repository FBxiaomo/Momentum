import { afterEach, describe, expect, it } from "vitest";
import { CAT_IDS, catActivity, catId } from "./cat-state";
import { applyPiRunStatus } from "../../../lib/pi-run-status";
import { useStatusStore } from "../../../stores/status-store";
const signals = (sid: string) => useStatusStore.getState().bySession[sid]?.signals;
afterEach(() => useStatusStore.getState().reset());
describe("Mlin cat presentation", () => {
  it("retains all five styles, migrates unknown/legacy choices without writing to storage", () => {
    for (const id of CAT_IDS) expect(catId(id)).toBe(id);
    for (const old of [null, "", "catgirl-nap", "maid", "mai"]) expect(catId(old)).toBe("mai");
  });
  it("does not mark a disappearing stream as completed", () => {
    applyPiRunStatus("a", {type:"turn_end"});
    expect(catActivity(signals("a"), false, false)).toBe("idle");
  });
  it("follows the current session's latest semantic signals, independent of translated text", () => {
    const status = useStatusStore.getState();
    status.pushSignal("a","request","text in any language");
    expect(catActivity(signals("a"),true,false)).toBe("thinking");
    status.pushSignal("a","request","✍",undefined,undefined,"text");
    expect(catActivity(signals("a"),true,false)).toBe("replying");
    status.pushSignal("a","tool:x","tool");
    expect(catActivity(signals("a"),true,false)).toBe("thinking");
    applyPiRunStatus("b",{type:"waiting_user",waiting:true});
    expect(catActivity(signals("b"),true,false)).toBe("listening");
    expect(catActivity(signals("a"),true,false)).toBe("thinking");
  });
  it.each([["completed","done"],["cancelled","stopped"],["failed","error"]] as const)("shows %s as %s", (outcome, state) => {
    applyPiRunStatus("s",{type:"turn_end",outcome});
    expect(catActivity(signals("s"), false, false)).toBe(state);
  });
  it("does not celebrate if completion races with an explicit stop", () => {
    applyPiRunStatus("s",{type:"turn_end",outcome:"completed"},true);
    expect(catActivity(signals("s"),false,false)).toBe("stopped");
  });
});
