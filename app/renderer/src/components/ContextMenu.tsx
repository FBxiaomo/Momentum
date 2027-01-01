import { isCompositionKey, navigateMenu } from "./ui/menu";
import { appText, useUiLocale } from "../lib/i18n";
import { useLayoutEffect, useRef, useState } from "react";
import type { ChatFileLinkAction } from "@shared/chat-file-link";
import { RoundedIcon } from "./ui/RoundedIcon";
import { useLayerPresence } from "./ui/use-layer-presence";

const fileIcons = { open: "file", browser: "external", reveal: "folderOpen" } as const;

export interface ContextMenuItem {
  label: string;
  onClick: () => void;
  fileAction?: ChatFileLinkAction;
}

export interface ContextMenuData {
  x: number;
  y: number;
  items: ContextMenuItem[];
  filePath?: string;
  linkBounds?: DOMRect;
}

export function contextMenuPosition(x: number, y: number, width: number, height: number, viewportWidth: number, viewportHeight: number) {
  return {
    left: Math.max(4, Math.min(x, viewportWidth - width - 4)),
    top: Math.max(4, Math.min(y, viewportHeight - height - 4)),
  };
}

/** 轻量右键菜单：fixed 定位在鼠标处，点击外部/Escape/失焦关闭 */
export function ContextMenu({ menu, onClose }: { menu: ContextMenuData | null; onClose: () => void }): JSX.Element | null {
  const locale = useUiLocale();
  const ref = useRef<HTMLDivElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  const { value: shown, layerProps } = useLayerPresence(menu, ref);
  const [position, setPosition] = useState({ left: menu?.x ?? 0, top: menu?.y ?? 0 });
  useLayoutEffect(() => {
    if (!menu) return;
    const place = () => {
      const rect = ref.current;
      if (!rect) return;
      // 链接旁能放下菜单时，避免遮住用户正在操作的文件名。
      const link = menu.linkBounds;
      const beside = link && link.right + 8 + rect.offsetWidth <= window.innerWidth - 4;
      const left = beside ? link.right + 8 : menu.x;
      const top = beside ? link.top : link ? link.bottom + 4 : menu.y;
      setPosition(contextMenuPosition(left, top, rect.offsetWidth, rect.offsetHeight, window.innerWidth, window.innerHeight));
    };
    place();
    if (document.activeElement instanceof HTMLElement && !ref.current?.contains(document.activeElement)) {
      restore.current = document.activeElement;
    }
    ref.current?.querySelector("button")?.focus({ preventScroll: true });
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [menu, locale]);
  useLayoutEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest("[data-context-menu]")) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || isCompositionKey(e) || e.defaultPrevented) return;
      e.preventDefault();
      if (ref.current?.contains(document.activeElement) && restore.current?.isConnected) {
        restore.current.focus({ preventScroll: true });
      }
      onClose();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", onClose);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onClose);
    };
  }, [menu, onClose]);

  if (!shown) return null;
  const filename = shown.filePath?.split(/[\\/]/).pop();
  return (
    <div
      ref={ref}
      {...layerProps}
      data-context-menu={menu ? true : undefined}
      data-overlay-escape={menu ? true : undefined}
      data-chat-file-path={shown.filePath}
      role="menu"
      aria-label={filename}
      onKeyDown={navigateMenu}
      className="md-menu fixed z-dropdown w-max max-w-[calc(100vw-8px)] max-h-[calc(100vh-8px)] overflow-x-hidden overflow-y-auto"
      style={position}
      onContextMenu={(e) => e.preventDefault()}
    >
      {filename && <div role="presentation" className="max-w-64 truncate px-2.5 py-1.5 text-[length:var(--text-caption)] text-text-muted" title={shown.filePath}>
        {filename}
      </div>}
      {shown.items.map((item, i) => (
        <button
          key={i}
          type="button"
          role="menuitem"
          data-chat-file-action={item.fileAction}
          className="md-menu-item"
          onClick={() => { onClose(); item.onClick(); }}
        >
          {item.fileAction && <RoundedIcon name={fileIcons[item.fileAction]} size={16} className="shrink-0 text-text-secondary" />}
          {appText(item.label)}
        </button>
      ))}
    </div>
  );
}
