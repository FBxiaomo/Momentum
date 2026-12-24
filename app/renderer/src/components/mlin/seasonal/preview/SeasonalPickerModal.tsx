import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { uiText, useUiLocale } from "../../../../lib/i18n";
import { SEASONAL_CATALOG } from "../catalog";
import { SeasonalThumb } from "../scenes/SeasonalThumb";
import type { SceneGroup } from "../types";
import "../seasonal.css";

interface SeasonalPickerModalProps {
  open: boolean;
  /** 当前模式：auto 或 pinned */
  mode: "auto" | "pinned";
  /** 当前固定场景 ID */
  pinnedSceneId: string | null;
  /** 自动模式当前命中的场景 ID（用于展示“自动跟随日期”副标题） */
  autoSceneId: string;
  onClose: () => void;
  onSelectAuto: () => void;
  onSelectScene: (sceneId: string) => void;
}

const GROUPS: ReadonlyArray<"all" | SceneGroup> = [
  "all",
  "season",
  "solar-term",
  "cn-festival",
  "intl-festival",
  "fun-anniversary",
];

/**
 * 场景主题选择面板：替代原生下拉框，支持按分类、关键词和静态缩略图快速挑选 80 个岁时场景或恢复自动跟随。
 */
export function SeasonalPickerModal({
  open,
  mode,
  pinnedSceneId,
  autoSceneId,
  onClose,
  onSelectAuto,
  onSelectScene,
}: SeasonalPickerModalProps): JSX.Element | null {
  useUiLocale();
  const dialogRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [group, setGroup] = useState<"all" | SceneGroup>("all");
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!open) return;
    setGroup("all");
    setQuery("");
    window.requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return SEASONAL_CATALOG.filter((item) => {
      if (group !== "all" && item.group !== group && !item.altCategories?.includes(group as never)) {
        return false;
      }
      if (!q) return true;
      const name = uiText(`seasonal.scene.${item.id}.name`).toLowerCase();
      const desc = uiText(`seasonal.scene.${item.id}.desc`).toLowerCase();
      return name.includes(q) || desc.includes(q) || item.id.includes(q);
    });
  }, [group, query]);

  if (!open) return null;

  const currentYear = new Date().getFullYear();

  return createPortal(
    <div
      className="sm-preview-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="sm-picker-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={uiText("seasonal.picker.title")}
        tabIndex={-1}
      >
        <div className="sm-preview-header">
          <div>
            <h2 className="text-sm font-semibold">{uiText("seasonal.picker.title")}</h2>
            <p className="text-xs text-text-secondary">{uiText("seasonal.picker.subtitle")}</p>
          </div>
          <button type="button" className="sm-btn-ghost" onClick={onClose}>
            {uiText("seasonal.preview.close")}
          </button>
        </div>

        <div className="sm-picker-toolbar">
          <button
            type="button"
            className="sm-picker-auto-card"
            aria-pressed={mode === "auto"}
            onClick={() => {
              onSelectAuto();
              onClose();
            }}
          >
            <span className="min-w-0 flex-1 text-left">
              <span className="block text-xs font-medium">{uiText("ui.LabsTab.seasonalModeAuto")}</span>
              <span className="block truncate text-[11px] text-text-secondary">
                {uiText("seasonal.picker.autoCurrent", { v0: uiText(`seasonal.scene.${autoSceneId}.name`) })}
              </span>
            </span>
            {mode === "auto" && (
              <span className="sm-picker-badge">{uiText("seasonal.picker.activeBadge")}</span>
            )}
          </button>

          <input
            ref={searchRef}
            type="search"
            className="sm-preview-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={uiText("seasonal.preview.searchPlaceholder")}
            aria-label={uiText("seasonal.preview.searchPlaceholder")}
          />

          <div className="sm-preview-tabs" role="group" aria-label={uiText("seasonal.preview.filterCategory")}>
            {GROUPS.map((g) => (
              <button
                key={g}
                type="button"
                className="sm-preview-tab"
                aria-pressed={group === g}
                onClick={() => setGroup(g)}
              >
                {uiText(`seasonal.group.${g}`)}
              </button>
            ))}
          </div>
        </div>

        <div className="sm-picker-grid-wrap">
          {filtered.length === 0 ? (
            <p className="py-8 text-center text-xs text-text-secondary">{uiText("seasonal.picker.empty")}</p>
          ) : (
            <div className="sm-picker-grid" role="listbox" aria-label={uiText("seasonal.preview.sceneList")}>
              {filtered.map((item) => {
                const selected = mode === "pinned" && pinnedSceneId === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className="sm-picker-card"
                    onClick={() => {
                      onSelectScene(item.id);
                      onClose();
                    }}
                  >
                    <SeasonalThumb scene={item} year={currentYear} />
                    <span className="min-w-0 flex-1 text-left">
                      <span className="block truncate text-xs font-medium">
                        {uiText(`seasonal.scene.${item.id}.name`)}
                      </span>
                      <span className="block truncate text-[11px] text-text-secondary">
                        {uiText(`seasonal.group.${item.group}`)}
                        {!item.autoEnabled ? ` · ${uiText("seasonal.preview.manualOnlyBadge")}` : ""}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
