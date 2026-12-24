import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SeasonalRichness } from "@shared/seasonal-moments";
import { uiText, useUiLocale } from "../../../../lib/i18n";
import { useCatId } from "../../../../stores/mlin-launcher-layout";
import { CatVisual } from "../../cats/CatVisual";
import { DEFAULT_BOT, PET_IDS, type PetId } from "../../cats/cat-state";
import { useBots } from "../../cats/bot-store";
import { resolveActiveScene } from "../calendar/resolver";
import { SEASONAL_CATALOG } from "../catalog";
import { SeasonalSceneLayer } from "../scenes/SeasonalSceneLayer";
import { SeasonalThumb } from "../scenes/SeasonalThumb";
import { usePrefersReducedMotion } from "../scenes/useSeasonalClock";
import type { SceneGroup, SceneMeta } from "../types";
import "../seasonal.css";

interface SeasonalPreviewModalProps {
  open: boolean;
  initialSceneId?: string | null;
  richness: SeasonalRichness;
  reducedMotion: "system" | "reduce";
  onClose: () => void;
  /** 仅当用户显式点击「应用此场景」时触发 */
  onApplyScene: (sceneId: string) => void;
}

const GROUPS: ReadonlyArray<"all" | SceneGroup> = [
  "all",
  "season",
  "solar-term",
  "cn-festival",
  "intl-festival",
  "fun-anniversary",
];

function groupLabel(group: "all" | SceneGroup): string {
  return uiText(`seasonal.group.${group}`);
}

function readDocumentTheme(): "light" | "dark" {
  if (typeof document === "undefined") return "light";
  const root = document.documentElement;
  if (root.dataset.theme === "dark" || root.classList.contains("dark")) return "dark";
  return "light";
}

/**
 * 岁时彩蛋独立预览弹窗：
 * - 总开关关闭时也可浏览全部场景（列表为静态缩略图，仅选中项运行）
 * - 支持分类、搜索、切换伙伴、明暗、宽窄、模拟日期与重播互动
 * - 取消或关闭不修改真实设置或系统时间
 */
export function SeasonalPreviewModal({
  open,
  initialSceneId,
  richness,
  reducedMotion,
  onClose,
  onApplyScene,
}: SeasonalPreviewModalProps): JSX.Element | null {
  useUiLocale();
  const activePet = useCatId();
  const bots = useBots();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [group, setGroup] = useState<"all" | SceneGroup>("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string>(initialSceneId ?? SEASONAL_CATALOG[0]!.id);
  const [pet, setPet] = useState<PetId>(activePet);
  const [theme, setTheme] = useState<"light" | "dark">(readDocumentTheme);
  const [widthMode, setWidthMode] = useState<"normal" | "narrow">("normal");
  const [simDate, setSimDate] = useState("");
  const [burst, setBurst] = useState(false);
  const [lit, setLit] = useState(false);
  const [opened, setOpened] = useState(false);
  const reduced = usePrefersReducedMotion(reducedMotion);

  useEffect(() => {
    if (!open) return;
    setSelectedId(initialSceneId ?? SEASONAL_CATALOG[0]!.id);
    setPet(activePet);
    setTheme(readDocumentTheme());
    setSimDate("");
    dialogRef.current?.focus({ preventScroll: true });
  }, [open, initialSceneId, activePet]);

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
      return name.includes(q) || item.id.includes(q);
    });
  }, [group, query]);

  const selectedScene: SceneMeta = useMemo(
    () => SEASONAL_CATALOG.find((s) => s.id === selectedId) ?? filtered[0] ?? SEASONAL_CATALOG[0]!,
    [selectedId, filtered],
  );

  // 如果用户填写了模拟日期，展示该日期对应的真实解析结果
  const simulatedYear = simDate && /^\d{4}-\d{2}-\d{2}$/.test(simDate) ? Number(simDate.slice(0, 4)) : 2026;
  const simulatedNote = useMemo(() => {
    if (!simDate || !/^\d{4}-\d{2}-\d{2}$/.test(simDate)) return null;
    const [y, m, d] = simDate.split("-").map(Number);
    const dt = new Date(y!, m! - 1, d!, 12, 0, 0);
    const res = resolveActiveScene({
      now: dt,
      settings: {
        enabled: true,
        mode: "auto",
        pinnedSceneId: null,
        richness,
        reducedMotion,
        firstEnabledDate: null,
        categories: {
          "solar-term": true,
          "cn-festival": true,
          "intl-festival": true,
          "fun-anniversary": true,
        },
      },
      locale: typeof navigator !== "undefined" ? navigator.language : undefined,
    });
    return res;
  }, [simDate, richness, reducedMotion]);

  if (!open) return null;

  const petChoices: PetId[] = [DEFAULT_BOT, ...PET_IDS, ...bots.map((b) => b.id)];

  const replay = () => {
    if (reduced) return;
    setBurst(false);
    setLit(true);
    setOpened(true);
    window.requestAnimationFrame(() => setBurst(true));
    window.setTimeout(() => {
      setBurst(false);
      setLit(false);
      setOpened(false);
    }, 1100);
  };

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
        className="sm-preview-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={uiText("seasonal.preview.title")}
        tabIndex={-1}
      >
        <div className="sm-preview-header">
          <div>
            <h2 className="text-sm font-semibold">{uiText("seasonal.preview.title")}</h2>
            <p className="mt-0.5 text-xs text-text-secondary">{uiText("seasonal.preview.subtitle")}</p>
          </div>
          <button
            type="button"
            className="dialog-close-button"
            aria-label={uiText("seasonal.preview.close")}
            onClick={onClose}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>

        <div className="sm-preview-body">
          <aside className="sm-preview-sidebar">
            <input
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
                  {groupLabel(g)}
                </button>
              ))}
            </div>
            <div className="sm-preview-list" role="listbox" aria-label={uiText("seasonal.preview.sceneList")}>
              {filtered.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={selectedScene.id === item.id}
                  className="sm-preview-item"
                  onClick={() => {
                    setSelectedId(item.id);
                    setSimDate("");
                  }}
                >
                  <SeasonalThumb scene={item} year={simulatedYear} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium">
                      {uiText(`seasonal.scene.${item.id}.name`)}
                    </span>
                    <span className="block truncate text-[11px] text-text-secondary">
                      {groupLabel(item.group)}
                      {!item.autoEnabled ? ` · ${uiText("seasonal.preview.manualOnlyBadge")}` : ""}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </aside>

          <main className="sm-preview-main">
            <div className="sm-preview-canvas" data-theme={theme} data-width={widthMode}>
              <div className="sm-preview-stage">
                <div className="sm-preview-stage-actors">
                  <div style={{ position: "absolute", bottom: "8px" }}>
                    <SeasonalSceneLayer
                      scene={selectedScene}
                      year={simulatedYear}
                      variantDay={selectedScene.id === "cn-spring-day2-5" ? 2 : 1}
                      richness={richness}
                      stageWidth={widthMode === "narrow" ? 156 : 232}
                      reduced={reduced}
                      paused={false}
                      narrow={widthMode === "narrow"}
                      lit={lit}
                      opened={opened}
                      burst={burst}
                    />
                  </div>
                  <div style={{ position: "relative", zIndex: 2 }}>
                    <CatVisual cat={pet} size={90} still={reduced} />
                  </div>
                </div>
                <div className="sm-preview-composer">
                  {uiText("seasonal.preview.mockComposer")}
                </div>
              </div>
            </div>

            <div className="sm-preview-panel">
              <div className="sm-preview-info">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-text-primary">
                    {uiText(`seasonal.scene.${selectedScene.id}.name`)}
                  </h3>
                  <span className="sm-preview-badge">
                    {groupLabel(selectedScene.group)}
                  </span>
                </div>
                <p className="mt-1 text-xs text-text-secondary">
                  {uiText(`seasonal.scene.${selectedScene.id}.desc`)}
                </p>
                {!selectedScene.autoEnabled && selectedScene.manualOnlyReasonKey && (
                  <p className="mt-1 text-xs text-text-secondary">
                    {uiText(selectedScene.manualOnlyReasonKey)}
                  </p>
                )}
                {simulatedNote && (
                  <p className="mt-1 text-xs text-text-secondary">
                    {uiText("seasonal.preview.simulatedResult", {
                      v0: simDate,
                      v1: uiText(`seasonal.scene.${simulatedNote.scene.id}.name`),
                    })}
                  </p>
                )}
              </div>

              <div className="sm-preview-controls">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    className="sm-preview-chip"
                    aria-pressed={theme === "dark"}
                    onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
                  >
                    {theme === "dark" ? uiText("seasonal.preview.dark") : uiText("seasonal.preview.light")}
                  </button>
                  <button
                    type="button"
                    className="sm-preview-chip"
                    aria-pressed={widthMode === "narrow"}
                    onClick={() => setWidthMode((w) => (w === "narrow" ? "normal" : "narrow"))}
                  >
                    {widthMode === "narrow" ? uiText("seasonal.preview.narrow") : uiText("seasonal.preview.normal")}
                  </button>
                  <button type="button" className="sm-preview-chip" onClick={replay} disabled={reduced}>
                    {uiText("seasonal.preview.replay")}
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <label className="flex items-center gap-1.5 text-xs text-text-secondary">
                    <span>{uiText("seasonal.preview.simulateDate")}</span>
                    <input
                      type="date"
                      className="sm-preview-input"
                      value={simDate}
                      onChange={(e) => {
                        const next = e.target.value;
                        setSimDate(next);
                        if (/^\d{4}-\d{2}-\d{2}$/.test(next)) {
                          const [y, m, d] = next.split("-").map(Number);
                          const resolved = resolveActiveScene({
                            now: new Date(y!, m! - 1, d!, 12, 0, 0),
                            settings: {
                              enabled: true,
                              mode: "auto",
                              pinnedSceneId: null,
                              richness,
                              reducedMotion,
                              firstEnabledDate: null,
                              categories: {
                                "solar-term": true,
                                "cn-festival": true,
                                "intl-festival": true,
                                "fun-anniversary": true,
                              },
                            },
                          });
                          setSelectedId(resolved.scene.id);
                        }
                      }}
                    />
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-text-secondary">
                    <span>{uiText("seasonal.preview.partner")}</span>
                    <select
                      className="sm-preview-input"
                      value={pet}
                      onChange={(e) => setPet(e.target.value as PetId)}
                    >
                      {petChoices.map((id) => {
                        const custom = bots.find((b) => b.id === id);
                        return (
                          <option key={id} value={id}>
                            {custom ? custom.design.name : uiText(`mlin.cat.${id}`)}
                          </option>
                        );
                      })}
                    </select>
                  </label>
                </div>
              </div>
            </div>
          </main>
        </div>

        <div className="sm-preview-footer">
          <button type="button" className="settings-action" data-tone="quiet" onClick={onClose}>
            {uiText("seasonal.preview.cancel")}
          </button>
          <button
            type="button"
            className="settings-action btn-accent"
            onClick={() => onApplyScene(selectedScene.id)}
          >
            {uiText("seasonal.preview.apply")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
