// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { uiText } from "../../lib/i18n";
import { confirmDialog } from "../ui/ConfirmDialog";

vi.mock("../ui/ConfirmDialog", () => ({ confirmDialog: vi.fn() }));

// 二维码渲染与业务无关，图直接给个占位
vi.mock("qrcode", () => ({ default: { toDataURL: async (uri: string) =>
  uri.includes("&cert=") ? "data:image/png;base64,BBBB" : "data:image/png;base64,AAAA" } }));

import { MobileTerminalSection } from "./MobileTerminalSection";

/**
 * 「连接手机」的简化界面：默认只给方式卡片和单一操作，二维码按需展示，
 * 端口/地址等参数收进「高级设置」；高级开关仍与二维码页签联动。
 */

let container: HTMLDivElement;
let root: Root;
let webEnabled: boolean;
let appEnabled: boolean;

function webStatus() {
  return {
    enabled: webEnabled,
    port: 47_779,
    running: webEnabled,
    lanAddresses: ["192.168.1.8"],
    onlineWebDevices: 0,
    bridgeReady: true,
  };
}

function appStatus() {
  return { enabled: appEnabled, running: appEnabled, port: 47_778, paired: 0, online: 0 };
}

function unsubscribe(): void {}

function stubElectron(): void {
  (window as unknown as { electronAPI: unknown }).electronAPI = {
    mobileWeb: {
      getStatus: async () => webStatus(),
      setEnabled: async (next: boolean) => { webEnabled = next; return webStatus(); },
      setPort: async () => webStatus(),
      createPairLink: async () => ({ code: "ABCDEFGHIJ", expiresAt: Date.now() + 60_000 }),
      onStatusChanged: () => unsubscribe,
    },
    mobileTerminal: {
      getStatus: async () => appStatus(),
      setEnabled: async (next: boolean) => { appEnabled = next; return appStatus(); },
      setPort: async () => appStatus(),
      createOffer: async () => ({ uri: "momentum://pair?h=192.168.1.8&p=47778&c=ABCDEF", expiresAt: Date.now() + 90_000 }),
      listDevices: async () => [],
      revoke: async () => true,
      onChanged: () => unsubscribe,
      onPairRequest: () => unsubscribe,
      onError: () => unsubscribe,
    },
  };
}

function card(kind: "phone" | "browser"): HTMLElement {
  const node = container.querySelector<HTMLElement>(`[data-channel="${kind}"]`);
  if (!node) throw new Error(`找不到 ${kind} 卡片`);
  return node;
}

function buttonByText(scope: ParentNode, text: string): HTMLButtonElement {
  const button = [...scope.querySelectorAll("button")].find((node) => node.textContent?.trim() === text);
  if (!button) throw new Error(`找不到按钮 ${text}`);
  return button;
}

async function flush(): Promise<void> {
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  webEnabled = false;
  appEnabled = true;
  stubElectron();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(MobileTerminalSection)));
  await flush();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("默认只展示连接方式卡片，二维码和端口参数不直接露出来", () => {
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector<HTMLButtonElement>("[aria-expanded]")?.getAttribute("aria-expanded")).toBe("false");
  const port = container.querySelector<HTMLInputElement>('input[inputmode="numeric"]');
  expect(port?.closest("[inert]")).not.toBeNull();
  expect(card("phone").textContent).toContain(uiText("ui.MobileTerminalSection.showQr"));
  expect(card("browser").textContent).toContain(uiText("ui.MobileTerminalSection.connectAction"));
});

it("离线时仍能单独撤销 Mlin，对其他同名设备、文档授权和配对没有操作", async () => {
  const mobile = window.electronAPI.mobileTerminal;
  const first = { id: "one", name: "Phone", pairedAt: 11, lastSeen: 22, online: false, mlinChatAuthorized: true };
  mobile.listDevices = async () => [first, { ...first, id: "two", mlinChatAuthorized: false }, { ...first, id: "web-a" }];
  mobile.revokeMlinChat = vi.fn(async () => { first.mlinChatAuthorized = false; return { ok: true }; });
  mobile.revoke = vi.fn();
  await act(async () => root.render(createElement(MobileTerminalSection, { key: "paired" })));
  await flush();
  const label = uiText("ui.MobileTerminalSection.revokeMlin");
  const buttons = () => [...container.querySelectorAll("button")].filter(node => node.textContent === label);
  expect(buttons()).toHaveLength(1);
  expect(container.textContent).toContain(uiText("ui.MobileTerminalSection.mlinGranted"));
  vi.mocked(confirmDialog).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await act(async () => buttonByText(container, label).click());
  expect(mobile.revokeMlinChat).not.toHaveBeenCalled();
  await act(async () => buttonByText(container, label).click());
  await flush();
  expect(mobile.revokeMlinChat).toHaveBeenCalledExactlyOnceWith("one", 11);
  expect(mobile.revoke).not.toHaveBeenCalled();
  expect(buttons()).toHaveLength(0);
  expect(container.textContent).toContain(uiText("ui.MobileTerminalSection.mlinDenied"));
});

it("点击手机浏览器的扫码连接会开启通道并展示浏览器二维码，收起后隐藏", async () => {
  await act(async () => buttonByText(card("browser"), uiText("ui.MobileTerminalSection.connectAction")).click());
  await flush();
  expect(webEnabled).toBe(true);
  expect(container.querySelector("img")?.getAttribute("alt")).toBe(uiText("ui.MobileWebTab.qrAltWeb"));
  expect(container.querySelector("details")?.textContent ?? "").not.toContain("ABCDEF");
  expect(card("browser").textContent).toContain(uiText("ui.MobileTerminalSection.showQr"));
  await act(async () => buttonByText(container, uiText("ui.MobileTerminalSection.closeQr")).click());
  expect(container.querySelector("img")).toBeNull();
});

it("点击手机 App 的查看二维码展示 App 码，不影响浏览器通道", async () => {
  await act(async () => buttonByText(card("phone"), uiText("ui.MobileTerminalSection.showQr")).click());
  await flush();
  expect(container.querySelector("img")?.getAttribute("alt")).toBe(uiText("ui.MobileWebTab.qrAltApp"));
  expect(container.querySelector("details")?.textContent).toContain("192.168.1.8:47778");
  expect(container.querySelector("details")?.textContent).toContain("ABCDEF");
  expect(webEnabled).toBe(false);
});

it("公网默认显示 340px 指纹码，切换兼容码复用原配对请求", async () => {
  const base = "momentum://pair?h=192.0.2.1&p=443&c=ABCDEF&r=route";
  const createOffer = vi.fn(async () => ({
    uri: base + "&pin=compact", legacyUri: base + "&cert=full", expiresAt: Date.now() + 90_000,
  }));
  Object.assign(window.electronAPI.mobileTerminal, { createOffer });
  await act(async () => buttonByText(card("phone"), uiText("ui.MobileTerminalSection.showQr")).click());
  await flush();
  const qr = () => container.querySelector("img")!;
  expect(qr().classList.contains("w-[340px]")).toBe(true);
  expect(qr().src).toContain("AAAA");
  await act(async () => buttonByText(container, uiText("ui.MobileWebTab.legacyQr")).click());
  expect(qr().src).toContain("BBBB");
  await act(async () => buttonByText(container, uiText("ui.MobileWebTab.compactQr")).click());
  expect(qr().src).toContain("AAAA");
  expect(createOffer).toHaveBeenCalledTimes(1);
});

it("高级设置里的开关仍与二维码联动：打开即展示，关掉正在看的退回另一条", async () => {
  await act(async () => buttonByText(container, uiText("ui.MobileTerminalSection.advanced")).click());
  const webSwitch = container.querySelector<HTMLButtonElement>(
    `button[role="switch"][aria-label="${uiText("ui.MobileWebTab.enableLabel")}"]`,
  )!;
  await act(async () => webSwitch.click());
  await flush();
  expect(webEnabled).toBe(true);
  expect(container.querySelector("img")?.getAttribute("alt")).toBe(uiText("ui.MobileWebTab.qrAltWeb"));

  await act(async () => webSwitch.click());
  await flush();
  expect(webEnabled).toBe(false);
  expect(container.querySelector("img")?.getAttribute("alt")).toBe(uiText("ui.MobileWebTab.qrAltApp"));
});
