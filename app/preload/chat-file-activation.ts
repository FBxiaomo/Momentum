import { chatFileLinkSelector, chatFileTargetSelector, type ChatFileLinkAction } from "../shared/chat-file-link";

/** 右键只记录目标。必须由同一会话内的真实菜单点击选择操作，且仅能在该次点击中消费。 */
export function installChatFileActivation(host: Window) {
  let menu: { path: string; pane: Element } | undefined;
  let activation: { path: string; action: string; event: MouseEvent } | undefined;

  host.addEventListener("contextmenu", event => {
    menu = undefined;
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const file = event.target.closest<HTMLElement>(chatFileTargetSelector);
    const pane = file?.closest(".chat-workspace");
    if (pane && file?.dataset.chatFilePath) menu = { path: file.dataset.chatFilePath, pane };
  }, true);
  host.addEventListener("blur", () => { menu = undefined; });
  host.addEventListener("keydown", event => { if (event.key === "Escape") menu = undefined; }, true);
  host.addEventListener("click", event => {
    if (!event.isTrusted || event.button !== 0 || !(event.target instanceof Element)) return;
    const target = menu;
    menu = undefined;
    const link = event.target.closest<HTMLAnchorElement>(chatFileLinkSelector);
    const item = event.target.closest<HTMLButtonElement>("button[data-chat-file-action]");
    if (link?.dataset.chatFilePath) {
      activation = { path: link.dataset.chatFilePath, action: "open", event };
    } else if (target && item?.dataset.chatFileAction && item.parentElement?.parentElement === target.pane
      && item.parentElement.matches("[data-context-menu]") && item.parentElement.dataset.chatFilePath === target.path) {
      activation = { path: target.path, action: item.dataset.chatFileAction, event };
    } else return;
    setTimeout(() => { if (activation?.event === event) activation = undefined; }, 0);
  }, true);

  return (path: string, action: ChatFileLinkAction): boolean => {
    if (!activation?.event.eventPhase || activation.path !== path || activation.action !== action) return false;
    activation = undefined;
    return true;
  };
}
