// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { TodoButton } from "./TodoButton";
let host: HTMLDivElement, root: Root;
const update = vi.fn();
const todo = {id:7,title:"Original",status:"done" as const,createdAt:100,doneAt:200,note:"Details"};
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  update.mockReset();
  Object.assign(window, {electronAPI:{todos:{list:vi.fn(async () => ({ok:true,data:{todos:[todo]}})),onChanged:()=>()=>{},update}}});
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(createElement(TodoButton,{projectPath:"/fixture"})));
  await act(async () => host.querySelector("button")!.click());
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const popup = () => document.querySelector('[role="dialog"]');
const completed = () => [...popup()!.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")]
  .find(button => button.textContent?.includes("已完成"));
const toggleCompleted = () => act(async () => completed()!.click());
const edit = async () => act(async () => popup()!.querySelector<HTMLButtonElement>('[aria-label="编辑"]')!.click());
const enter = async (value: string) => act(async () => {
  const input = popup()!.querySelector<HTMLInputElement>('input[aria-label="编辑"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,value);
  input.dispatchEvent(new Event("input",{bubbles:true}));
});
it("uses the provided square-pen and updates the original item without replacing its metadata",async () => {
  await toggleCompleted();
  expect(popup()?.querySelector('[aria-label="编辑"] path')?.getAttribute("d")).toBe("M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7");
  await edit(); await enter(" Revised ");
  update.mockResolvedValue({ok:true});
  await act(async () => popup()!.querySelector('input[aria-label="编辑"]')!.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true})));
  expect(update).toHaveBeenCalledWith("/fixture",7,"Revised");
  expect(popup()!.querySelector('input[aria-label="编辑"]')).toBeNull();
});
it("keeps the draft on failure and Escape cancels editing without closing the list",async () => {
  await toggleCompleted();
  await edit(); await enter("Draft"); update.mockResolvedValue({ok:false,error:"Failure"});
  await act(async () => [...popup()!.querySelectorAll("button")].find(button=>button.textContent==="保存")!.click());
  expect(popup()!.querySelector<HTMLInputElement>('input[aria-label="编辑"]')?.value).toBe("Draft");
  expect(document.body.textContent).toContain("Failure");
  await act(async () => popup()!.querySelector('input[aria-label="编辑"]')!.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})));
  expect(popup()!.querySelector('input[aria-label="编辑"]')).toBeNull();
  expect(document.body.textContent).toContain("Original");
});
it("does not submit empty titles or Enter during IME composition",async () => {
  await toggleCompleted();
  await edit(); await enter(" ");
  expect([...popup()!.querySelectorAll("button")].find(button=>button.textContent==="保存")?.disabled).toBe(true);
  await enter("输入中");
  await act(async () => popup()!.querySelector('input[aria-label="编辑"]')!.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,isComposing:true})));
  expect(update).not.toHaveBeenCalled();
});
it("removes the previous project's editable rows while the next project is still loading",async()=>{
  await toggleCompleted();
  await edit(); await enter("Unsaved old project draft");
  vi.mocked(window.electronAPI.todos.list).mockImplementation(()=>new Promise(()=>{}));
  await act(async()=>root.render(createElement(TodoButton,{projectPath:"/other-project"})));
  expect(popup()?.querySelector('[aria-label="编辑"]') ?? null).toBeNull();
  expect(document.body.textContent).not.toContain("Original");
  await act(async()=>host.querySelector("button")!.click());
  expect(popup()?.querySelector('[aria-label="编辑"]') ?? null).toBeNull();
  expect(update).not.toHaveBeenCalled();
});

it("新增时忽略输入法确认，保存失败保留原文，等待时不重复提交", async () => {
  let finish!: (r: { ok: boolean; error: string }) => void;
  const add = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  Object.assign(window.electronAPI.todos, { add });
  const input = popup()!.querySelector("input")!;
  const key = (isComposing = false) => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing }));
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "测试输入");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { key(true); });
  expect(add).not.toHaveBeenCalled();
  await act(async () => { key(); key(); });
  expect(add).toHaveBeenCalledExactlyOnceWith("/fixture", "测试输入", undefined);
  await act(async () => finish({ ok: false, error: "无法保存项目待办，请重试" }));
  expect(input.value).toBe("测试输入");
  expect(popup()!.querySelector('[role="alert"]')!.textContent).toContain("无法保存");
});

it("项目路径规范化后，其他标签的同项目变更刷新角标，异项目变更不刷新", async () => {
  let changed!: (data: { projectPath: string }) => void;
  const projectPath = "/home/demo/workspace";
  const list = vi.fn().mockResolvedValue({ ok: true, projectPath, data: { todos: [] } });
  Object.assign(window.electronAPI.todos, {
    list, onChanged: (fn: typeof changed) => { changed = fn; return () => {}; },
  });
  await act(async () => root.render(createElement(TodoButton, { projectPath: "~/demo/workspace" })));
  expect(host.querySelector("button")!.textContent).toBe("");
  list.mockResolvedValue({ ok: true, projectPath, data: { todos: [{ ...todo, status: "open" }] } });
  await act(async () => changed({ projectPath: "/other" }));
  expect(list).toHaveBeenCalledOnce();
  await act(async () => changed({ projectPath }));
  expect(host.querySelector("button")!.textContent).toBe("1");
  expect(popup()).toBeNull();
});

it("摘录保留多行备注，超长内容提示精简，不静默截断", async () => {
  const add = vi.fn().mockResolvedValue({ ok: true });
  const captureTodo: { current: ((text: string) => void) | null } = { current: null };
  Object.assign(window.electronAPI.todos, { add });
  await act(async () => root.render(createElement(TodoButton, { projectPath: "/fixture", captureTodo })));
  const confirm = () => [...popup()!.querySelectorAll("button")].find(button => button.textContent === "添加")!;
  await act(async () => captureTodo.current!("标题\n" + "备".repeat(5001)));
  expect(confirm().disabled).toBe(true);
  expect(popup()!.querySelector("textarea")!.value.length).toBe(5001);
  expect(popup()!.querySelector('[role="alert"]')!.textContent).toContain("5000");
  await act(async () => captureTodo.current!("标题\r\n第一段\n第二段"));
  expect(add).not.toHaveBeenCalled();
  await act(async () => confirm().click());
  expect(add).toHaveBeenCalledExactlyOnceWith("/fixture", "标题", "第一段\n第二段");
});

it("勾选和删除失败时显示原因并保留原条目", async () => {
  await toggleCompleted();
  Object.assign(window.electronAPI.todos, {
    toggle: vi.fn().mockResolvedValue({ ok: false, error: "勾选失败" }),
    remove: vi.fn().mockRejectedValue(new Error("IPC")),
  });
  await act(async () => popup()!.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
  expect(popup()!.querySelector('[role="alert"]')!.textContent).toBe("勾选失败");
  await act(async () => popup()!.querySelector<HTMLButtonElement>('[aria-label="删除"]')!.click());
  expect(popup()!.querySelector('[role="alert"]')!.textContent).toContain("保存失败");
  expect(popup()!.textContent).toContain("Original");
});

it("未完成项在前，已完成项每次打开默认收起，取消完成后恢复到主列表", async () => {
  const reopen = async () => {
    await act(async () => host.querySelector("button")!.click());
    await act(async () => host.querySelector("button")!.click());
  };
  const active = { ...todo, id: 8, title: "待处理", status: "open" as const, doneAt: null };
  const list = vi.mocked(window.electronAPI.todos.list);
  list.mockResolvedValue({ ok: true, data: { todos: [todo, active] } });
  await reopen();
  const rows = () => [...popup()!.querySelectorAll('[role="checkbox"]')].map(el => el.getAttribute("aria-label"));
  expect(rows()).toEqual(["待处理"]);
  expect(completed()!.textContent).toContain("1");
  expect(completed()!.getAttribute("aria-expanded")).toBe("false");
  await toggleCompleted();
  expect(completed()!.getAttribute("aria-expanded")).toBe("true");
  expect(rows()).toEqual(["待处理", "Original"]);
  await reopen();
  expect(rows()).toEqual(["待处理"]);
  await toggleCompleted();
  const toggle = vi.fn().mockResolvedValue({ ok: true });
  Object.assign(window.electronAPI.todos, { toggle });
  list.mockResolvedValue({ ok: true, data: { todos: [{ ...todo, status: "open", doneAt: null }, active] } });
  await act(async () => popup()!.querySelector<HTMLButtonElement>('[role="checkbox"][aria-checked="true"]')!.click());
  expect(toggle).toHaveBeenCalledExactlyOnceWith("/fixture", todo.id);
  expect(completed()).toBeUndefined();
  expect(rows()).toHaveLength(2);
  expect(host.querySelector("button")!.textContent).toBe("2");
});

it.each(["摘录", "编辑"])("%s 时超宽标题从开头显示，后续编辑不改变光标位置", async mode => {
  vi.spyOn(HTMLInputElement.prototype, "clientWidth", "get").mockReturnValue(200);
  vi.spyOn(HTMLInputElement.prototype, "scrollWidth", "get").mockReturnValue(600);
  const title = "请检查长会话的草稿在重启后能否完整恢复，并验证同一项目的多个会话互不覆盖";
  const captureTodo: { current: ((text: string) => void) | null } = { current: null };
  vi.mocked(window.electronAPI.todos.list).mockResolvedValue({ ok: true, data: { todos: [{ ...todo, title }] } });
  await act(async () => root.render(createElement(TodoButton, { projectPath: "/long", captureTodo })));
  if (mode === "摘录") {
    await act(async () => captureTodo.current!(title));
  } else {
    await act(async () => host.querySelector("button")!.click());
    await toggleCompleted();
    await edit();
  }
  const input = popup()!.querySelector<HTMLInputElement>(mode === "摘录" ? 'input[aria-label="待办标题"]' : 'input[aria-label="编辑"]')!;
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe(title);
  expect([input.selectionStart, input.selectionEnd, input.scrollLeft]).toEqual([0, 0, 0]);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "现在" + title);
    input.setSelectionRange(2, 2);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(input.value).toBe("现在" + title);
  expect(input.selectionStart).toBe(2);
});
