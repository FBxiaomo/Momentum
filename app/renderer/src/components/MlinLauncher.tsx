import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { appText, uiText, useUiLocale } from "../lib/i18n";
import { ContextMenu, type ContextMenuData } from "./ContextMenu";
import { MlinAvatar } from "./MlinAvatar";
import { MAI_OUTLINE } from "./mlin/cats/art/mai";
import { useMlinLauncherDrag } from "./useMlinLauncherDrag";
import { setCharacterDocked, setCharacterHidden, useMlinLauncherLayout } from "../stores/mlin-launcher-layout";
import { toast } from "./ui/Toast";
import { companionGestures, gestureDuration, isDog, type PetGesture } from "./mlin/cats/cat-state";
import { MlinAppearanceModal } from "./mlin/MlinAppearanceModal";
import { SeasonalDockOverlay } from "./mlin/seasonal/scenes/SeasonalDockOverlay";
import "./mlin.css";

interface MlinLauncherProps {
  /** 助理名称（来自 Mlin 配置） */
  name: string;
  /** 当前是否正开着 Mlin 会话标签页 */
  active: boolean;
  /** 未读消息数（0 不显示徽标） */
  unread: number;
  onOpenInMainWindow: () => void;
  onOpenSettings?: () => void;
  onResetPrimary?: () => void;
}

/**
 * Mlin 入口：侧栏三行动作中的一行 + 悬浮伙伴。
 *
 * 悬浮伙伴默认停靠在会话输入框上沿；切到自由位置后可拖动并持久化。
 * 右键菜单只保留形象本身的操作（位置切换、形象设置、显隐）。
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
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const launcher = useRef<HTMLButtonElement>(null);
  const companionRef = useRef<HTMLButtonElement>(null);
  const [companionHovered, setCompanionHovered] = useState(false);
  const [companionFocused, setCompanionFocused] = useState(false);
  const visible = !layout.hidden && !active;
  const drag = useMlinLauncherDrag(
    layout.position,
    visible && !layout.docked,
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
    <span
      className="mlin-floating-unread"
      title={rowLabel}
      onPointerDown={e => e.stopPropagation()}
      onClick={e => {
        e.stopPropagation();
        onOpenInMainWindow();
      }}
    >
      {unreadLabel}
    </span>
  ) : null;

  const restore = useCallback(() => {
    try {
      setCharacterHidden(false);
      launcher.current?.focus({ preventScroll: true });
    } catch { toast(uiText("ui.Mlin.layoutSaveFailed")); }
  }, []);

  const showMenu = useCallback((
    x: number,
    y: number,
    pet: boolean,
  ) => {
    const items: ContextMenuData["items"] = [];
    if (pet && !layout.hidden) {
      items.push({
        label: layout.docked ? uiText("ui.Mlin.undockFromComposer") : uiText("ui.Mlin.dockToComposer"),
        onClick: () => {
          try { setCharacterDocked(!layout.docked); }
          catch { toast(uiText("ui.Mlin.layoutSaveFailed")); }
        },
      });
    } else if (!pet) {
      items.push({ label: uiText("ui.Mlin.openStandalone"), onClick: () => {
        void window.electronAPI?.window?.openMlin?.().catch(error => toast(appText(error instanceof Error ? error.message : String(error))));
      } });
      if (onOpenSettings) items.push({ label: uiText("ui.Mlin.settingsTitle"), onClick: onOpenSettings });
      if (onResetPrimary) items.push({ label: uiText("ui.Mlin.newPrimary"), onClick: onResetPrimary });
    }
    if (layout.hidden) {
      items.push({
        label: uiText("ui.Mlin.showCompanion"),
        onClick: restore,
      });
    }
    if (pet) items.push({ label: uiText("ui.Mlin.petSettings"), onClick: () => setAppearanceOpen(true) });
    if (pet && !layout.hidden) {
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
  }, [layout.docked, layout.hidden, onOpenSettings, onResetPrimary, restore]);

  function onContextMenu(event: MouseEvent<HTMLButtonElement>, pet: boolean) {
    event.preventDefault();
    showMenu(event.clientX, event.clientY, pet);
  }

  function onContextKey(event: KeyboardEvent<HTMLButtonElement>, pet: boolean) {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      showMenu(rect.left, rect.bottom, pet);
    }
  }

  const hint = layout.docked ? "ui.Mlin.dockedHint" : "ui.Mlin.floatingHint";

  return (
    <>
      <div className="sb-action mlin-launcher" data-active={active || undefined}>
        <button type="button" className="sb-action-icon mlin-sidebar-pet" aria-label={touchMai}
          title={touchMai} onClick={() => setWink(n => n + 1)}
          onContextMenu={e => onContextMenu(e, true)} onKeyDown={e => onContextKey(e, true)}>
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
          onContextMenu={e => onContextMenu(e, false)}
          onKeyDown={e => onContextKey(e, false)}
        >
          <span className="sb-action-label">{name}</span>
          {unread > 0 && <span className="mlin-unread" aria-hidden="true">{unreadLabel}</span>}
        </button>
        {layout.hidden && (
          <button type="button" className="mlin-restore" onClick={restore}
            title={uiText("ui.Mlin.showCompanion")}>
            {uiText("ui.Mlin.restorePet")}
          </button>
        )}
      </div>

      {visible && createPortal(
        <div className="mlin-dock" ref={drag.area}>
          <button
            ref={companionRef}
            type="button"
            className="mlin-floating-companion"
            style={layout.docked ? undefined : drag.style}
            data-docked={layout.docked || undefined}
            data-dog={isDog(layout.style) || undefined}
            data-dragging={(!layout.docked && drag.dragging) || undefined}
            data-settling={(!layout.docked && drag.settling) || undefined}
            {...(layout.docked ? {} : drag.handlers)}
            aria-label={uiText(hint, { v0: rowLabel })}
            title={uiText(hint, { v0: name })}
            data-paused={!!contextMenu || appearanceOpen || !!interaction || undefined}
            aria-haspopup="menu"
            onClick={interact}
            onPointerEnter={() => setCompanionHovered(true)}
            onPointerLeave={() => setCompanionHovered(false)}
            onFocus={() => setCompanionFocused(true)}
            onBlur={() => setCompanionFocused(false)}
            onContextMenu={e => onContextMenu(e, true)}
            onKeyDown={e => onContextKey(e, true)}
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

      {contextMenu && createPortal(
        <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />,
        document.body,
      )}
      <SeasonalDockOverlay
        active={visible && layout.docked}
        paused={!!contextMenu || appearanceOpen || !!interaction || companionHovered || companionFocused}
        companionSize={layout.size}
        companionStyle={layout.style}
        companionRef={companionRef}
      />
      <MlinAppearanceModal open={appearanceOpen} onClose={() => setAppearanceOpen(false)} />
    </>
  );
}
