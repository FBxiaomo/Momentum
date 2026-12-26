import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsStore } from "./settings-store";

describe("Labs Fluid Frost appearance", () => {
  const dataset: Record<string, string> = {};
  const set = vi.fn(async (_key: string, _value: unknown) => {});
  let get = vi.fn(async () => ({ labsNewUi: false }));

  beforeEach(() => {
    Object.keys(dataset).forEach(key => delete dataset[key]);
    get = vi.fn(async () => ({ labsNewUi: false }));
    set.mockClear();
    vi.stubGlobal("document", { documentElement: { dataset, style: { setProperty: vi.fn() } } });
    vi.stubGlobal("window", { electronAPI: { settings: { set, get } } });
    useSettingsStore.setState({ labsNewUi: false });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("adds the experiment attribute only when enabled and persists the selected setting", () => {
    const { setLabsNewUi } = useSettingsStore.getState();
    setLabsNewUi(true);
    expect(dataset.labsFluidFrost).toBe("true");
    expect(set).toHaveBeenCalledWith("labsNewUi", true);
    setLabsNewUi(false);
    expect(dataset).not.toHaveProperty("labsFluidFrost");
    expect(set).toHaveBeenCalledWith("labsNewUi", false);
  });

  it("applies the saved setting on load and reverses it when switching off", async () => {
    get.mockResolvedValueOnce({ labsNewUi: true });
    await useSettingsStore.getState().loadFromElectron();
    expect(useSettingsStore.getState().labsNewUi).toBe(true);
    expect(dataset.labsFluidFrost).toBe("true");
    await useSettingsStore.getState().loadFromElectron();
    expect(useSettingsStore.getState().labsNewUi).toBe(false);
    expect(dataset).not.toHaveProperty("labsFluidFrost");
  });

  it("restores the persisted appearance when saving fails", async () => {
    set.mockRejectedValueOnce(new Error("QA write failed"));
    useSettingsStore.getState().setLabsNewUi(true);
    await vi.waitFor(() => expect(useSettingsStore.getState().labsNewUi).toBe(false));
    expect(dataset).not.toHaveProperty("labsFluidFrost");
  });

  it("does not let a stale asynchronous settings load undo a more recent selection", async () => {
    let finish!: (value: { labsNewUi: boolean }) => void;
    get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const load = useSettingsStore.getState().loadFromElectron();
    useSettingsStore.getState().setLabsNewUi(true);
    finish({ labsNewUi: false });
    await load;
    expect(useSettingsStore.getState().labsNewUi).toBe(true);
    expect(dataset.labsFluidFrost).toBe("true");
  });
});
