import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { uiText, appText, useUiLocale } from "../lib/i18n";
import { ContextMenu, type ContextMenuData } from "./ContextMenu";
import { MlinAvatar } from "./MlinAvatar";
import { MAI_OUTLINE } from "./mlin/cats/art/mai";
import { useMlinLauncherDrag } from "./useMlinLauncherDrag";
import { setCharacterHidden, useMlinLauncherLayout } from "../stores/mlin-launcher-layout";
import { toast } from "./ui/Toast";
import { companionGestures, gestureDuration, type PetGesture } from "./mlin/cats/cat-state";
import "./mlin.css";

interface MlinLauncherProps {
  /** 助理名称（来自 Mlin 配置） */
  name: string;
  /** 当前是否正开着 Mlin 会话标签页 */
  active: boolean;
  /** 未读消息数（0 不显示徽标） */
  unread: number;
  onOpenInMainWindow: () => void;
  onOpenSettings: () => void;
  onResetPrimary: () => void;
}

/**
 * Mlin 入口：侧栏三行动作中的一行 + 可拖拽的悬浮伙伴。
 *
 * 头像、未读徽标、悬浮伙伴位置/显隐持久化、
 * 右键菜单（设置 / 新建主会话 / 隐藏伙伴）。悬浮伙伴挂在 body 上（不随侧栏滚动与折叠消失）。
 */
export function MlinLauncher({
  name,
  active,
  unread,
  onOpenInMainWindow,
  onOpenSettings,
  onResetPrimary,
}: MlinLauncherProps): JSX.Element {
  useUiLocale();
  const layout = useMlinLauncherLayout();
  const [contextMenu, setContextMenu] = useState<ContextMenuData | null>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const floating = useRef<HTMLButtonElement>(null);
  const drag = useMlinLauncherDrag(
    layout.position,
    !layout.hidden && !active,
    () => toast(uiText("ui.Mlin.layoutSaveFailed")),
  );

  const [wink, setWink] = useState(0);
  const [interaction, setInteraction] = useState<{ gesture: PetGesture; style: typeof layout.style }>();
  const sequence = useRef({ style: layout.style, index: 0 });
  const timeout = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timeout.current), []);
  function interact() {
    const actions = companionGestures(layout.style);
    if (sequence.current.style !== layout.style) sequence.current = { style: layout.style, index: 0 };
    const gesture = actions[sequence.current.index++ % actions.length]!;
    window.clearTimeout(timeout.current);
    setInteraction({ gesture, style: layout.style });
    timeout.current = window.setTimeout(() => setInteraction(undefined), gestureDuration(layout.style, gesture) * 1000 + 200);
  }

  const unreadLabel = unread > 99 ? "99+" : String(unread);
  const touchMai = uiText("mlin.cat.touch", { v0: uiText("mlin.cat.mai") });
  const rowLabel = unread > 0 ? `${name} · ${uiText("ui.Mlin.unread", { v0: unread })}` : name;

  const floatingBadge = unread > 0 ? (
    <svg className="mlin-floating-unread" viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="14" r="13" />
      <path d="M11 23h10l-4.3 6a.85.85 0 0 1-1.4 0z" />
      <text x="16" y="14" textAnchor="middle" dominantBaseline="central">{unreadLabel}</text>
    </svg>
  ) : null;

  const report = useCallback((error: unknown) => {
    toast(appText(error instanceof Error ? error.message : String(error)));
  }, []);

  const openChat = useCallback(() => {
    void window.electronAPI?.window?.openMlin?.().catch(report);
  }, [report]);

  const showMenu = useCallback((
    button: HTMLButtonElement | null,
    x: number,
    y: number,
  ) => {
    const items: ContextMenuData["items"] = [
      { label: uiText("ui.Mlin.openInMainWindow"), onClick: onOpenInMainWindow },
      { label: uiText("ui.Mlin.openStandalone"), onClick: openChat },
      { label: uiText("ui.Mlin.settingsTitle"), onClick: onOpenSettings },
      { label: uiText("ui.Mlin.newPrimary"), onClick: onResetPrimary },
    ];
    if (button === floating.current) {
      items.push({
        label: uiText("ui.Mlin.hideCompanion"),
        onClick: () => {
          try {
            setCharacterHidden(true);
            launcher.current?.focus({ preventScroll: true });
          } catch {
            toast(uiText("ui.Mlin.layoutSaveFailed"));
          }
        },
      });
    }
    setContextMenu({ x, y, items });
  }, [onOpenInMainWindow, openChat, onOpenSettings, onResetPrimary]);

  function onContextMenu(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    showMenu(event.currentTarget, event.clientX, event.clientY);
  }

  function onContextKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      showMenu(event.currentTarget, 0, 0);
    }
  }

  return (
    <>
      <div className="sb-action mlin-launcher" data-active={active || undefined}>
        <button type="button" className="sb-action-icon mlin-sidebar-pet" aria-label={touchMai}
          title={touchMai} onClick={() => setWink(n => n + 1)} onContextMenu={onContextMenu} onKeyDown={onContextKey}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 256 256" fill="none" stroke="currentColor" strokeWidth="16" strokeLinecap="round" strokeLinejoin="round">
            <path d={MAI_OUTLINE} />
            <g fill="currentColor" stroke="none">
              <circle cx="96" cy="127" r="13" />
              <circle key={wink} className={wink ? "mai-wink" : undefined} cx="169" cy="127" r="13" />
            </g>
            <path d="M115 149Q132 168 149 149" strokeWidth="13" />
          </svg>
        </button>
        <button
          ref={launcher}
          type="button"
          className="mlin-sidebar-open"
          aria-label={rowLabel}
          aria-current={active ? "page" : undefined}
          title={uiText("ui.Mlin.launcherHint", { v0: name })}
          aria-haspopup="menu"
          onClick={onOpenInMainWindow}
          onContextMenu={onContextMenu}
          onKeyDown={onContextKey}
        >
          <span className="sb-action-label">{name}</span>
          {unread > 0 && <span className="mlin-unread" aria-hidden="true">{unreadLabel}</span>}
        </button>
      </div>

      {!layout.hidden && !active && createPortal(
        <div className="mlin-dock" ref={drag.area}>
          <button
            ref={floating}
            type="button"
            className="mlin-floating-companion"
            style={drag.style}
            data-dragging={drag.dragging || undefined}
            data-settling={drag.settling || undefined}
            {...drag.handlers}
            aria-label={uiText("ui.Mlin.floatingHint", { v0: rowLabel })}
            title={uiText("ui.Mlin.floatingHint", { v0: name })}
            aria-haspopup="menu"
            onClick={interact}
            onContextMenu={onContextMenu}
            onKeyDown={onContextKey}
          >
            <MlinAvatar
              size={layout.size}
              style={layout.style}
              companion
              gesture={interaction?.style === layout.style ? interaction.gesture : undefined}
              badge={floatingBadge}
            />
          </button>
        </div>,
        document.body,
      )}

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </>
  );
}
