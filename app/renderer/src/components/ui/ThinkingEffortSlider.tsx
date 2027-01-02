import { useCallback, useEffect, useRef, useState, type JSX } from "react";

export interface EffortSliderOption {
  value: string;
  label: string;
}

export interface ThinkingEffortSliderProps {
  /** 档位选项（默认 5 档：低 → 最高） */
  options: readonly EffortSliderOption[];
  /** 当前选中档位值 */
  value: string;
  /** 档位变化回调 */
  onChange: (value: string) => void;
  /** 无障碍标签 */
  ariaLabel: string;
  id?: string;
  ariaDescribedBy?: string;
  /** 紧凑模式（用于输入栏弹层） */
  compact?: boolean;
  /** 手机输入卡内拖动时保留编辑器焦点，避免键盘收起挤走滑轨。 */
  keepEditorFocus?: boolean;
}

export function ThinkingEffortSlider(props: ThinkingEffortSliderProps): JSX.Element {
  return <DiscreteSlider {...props} variant="effort" />;
}

/** 指针连续跟手，值按最近刻度更新。只有思考强度在最高档展示流光。 */
export function DiscreteSlider({
  options,
  value,
  onChange,
  ariaLabel,
  id,
  ariaDescribedBy,
  compact = false,
  keepEditorFocus = false,
  variant = "range",
  numericValues = false,
}: ThinkingEffortSliderProps & { variant?: "effort" | "range"; numericValues?: boolean }): JSX.Element {
  const trackRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLSpanElement>(null);
  const pointerIdRef = useRef<number | null>(null);
  const pressOriginXRef = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [thumbDragging, setThumbDragging] = useState(false);
  const [dragPct, setDragPct] = useState<number | null>(null);

  const count = options.length;
  const maxIdx = Math.max(0, count - 1);
  const matchedIdx = options.findIndex((o) => o.value === value);
  // 历史值若为已移除的 off / minimal，安全落到第一档（低）
  const activeIdx = matchedIdx >= 0 ? matchedIdx : 0;
  const isMax = variant === "effort" && count > 1 && activeIdx === maxIdx;
  const snappedRatio = maxIdx > 0 ? activeIdx / maxIdx : 0;
  const displayRatio = dragging && dragPct !== null ? dragPct / 100 : snappedRatio;
  // 首尾刻度内缩半个轨道高度。指针换算和绘制必须使用相同的有效行程。
  const inset = variant === "effort" ? 10 : 5;
  const posAt = (ratio: number) => `calc(${inset}px + (100% - ${2 * inset}px) * ${ratio})`;
  const fillWidth = variant === "range" ? posAt(displayRatio) : `calc(20px + (100% - 20px) * ${displayRatio})`;

  // 仅在从非最高档切入最高档的瞬间触发一次 Ultra 抵达光环脉冲
  const prevIsMaxRef = useRef(isMax);
  const [maxPulseKey, setMaxPulseKey] = useState(0);
  useEffect(() => {
    if (isMax && !prevIsMaxRef.current) {
      setMaxPulseKey((k) => k + 1);
    }
    prevIsMaxRef.current = isMax;
  }, [isMax]);

  const clientXToRatio = useCallback((clientX: number): number => {
    const rail = railRef.current ?? trackRef.current;
    if (!rail) return 0;
    const rect = rail.getBoundingClientRect();
    const usable = rect.width - 2 * inset;
    if (usable <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left - inset) / usable));
  }, [inset]);

  const isHitOnThumb = useCallback((clientX: number, clientY: number): boolean => {
    const thumb = thumbRef.current;
    if (!thumb) return false;
    const rect = thumb.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    return Math.abs(clientX - cx) <= 16 && Math.abs(clientY - cy) <= 16;
  }, []);

  const commitRatio = useCallback((ratio: number) => {
    if (count === 0) return;
    const nextIdx = Math.round(ratio * maxIdx);
    const nextOpt = options[nextIdx];
    if (nextOpt && nextOpt.value !== value) {
      onChange(nextOpt.value);
    }
  }, [count, maxIdx, onChange, options, value]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== null || (e.button !== 0 && e.pointerType === "mouse")) return;
    e.preventDefault();
    const track = trackRef.current;
    if (!keepEditorFocus || !(document.activeElement instanceof HTMLTextAreaElement)) track?.focus();
    track?.setPointerCapture?.(e.pointerId);

    pointerIdRef.current = e.pointerId;
    pressOriginXRef.current = e.clientX;
    const ratio = clientXToRatio(e.clientX);
    commitRatio(ratio);

    const onThumb = isHitOnThumb(e.clientX, e.clientY);
    if (onThumb) {
      // 按住手柄时立即跟手，各种外观保留自己的按压形变。
      setDragging(true);
      setThumbDragging(true);
      setDragPct(ratio * 100);
    }
    // 点击轨道其他位置：先保持正圆形吸附，若按住后继续滑动则在 pointerMove 中无缝切入拖拽
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== e.pointerId) return;
    if (!dragging) {
      if (Math.abs(e.clientX - pressOriginXRef.current) < 3) return;
      setDragging(true);
      setThumbDragging(true);
    }
    const ratio = clientXToRatio(e.clientX);
    setDragPct(ratio * 100);
    commitRatio(ratio);
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== e.pointerId) return;
    pointerIdRef.current = null;
    if (dragging) {
      if (e.type === "pointerup") commitRatio(clientXToRatio(e.clientX));
      setDragging(false);
      setThumbDragging(false);
      setDragPct(null);
    }
    const track = trackRef.current;
    if (track?.hasPointerCapture?.(e.pointerId)) {
      track.releasePointerCapture(e.pointerId);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (count === 0) return;
    let nextIdx = activeIdx;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") nextIdx = Math.min(maxIdx, activeIdx + 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") nextIdx = Math.max(0, activeIdx - 1);
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = maxIdx;
    else return;

    e.preventDefault();
    const nextOpt = options[nextIdx];
    if (nextOpt && nextOpt.value !== value) {
      onChange(nextOpt.value);
    }
  };

  const activeOption = options[activeIdx];
  const rootClass = [
    "effort-slider",
    variant === "range" ? "md-range" : "",
    compact ? "effort-slider--compact" : "",
    dragging ? "is-dragging" : "",
    thumbDragging ? "is-thumb-dragging" : "",
    isMax ? "is-max" : "",
  ].filter(Boolean).join(" ");

  return (
    <div className={rootClass}>
      <div
        ref={trackRef}
        id={id}
        role="slider"
        tabIndex={0}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-valuemin={numericValues ? Number(options[0]?.value) : 0}
        aria-valuemax={numericValues ? Number(options[maxIdx]?.value) : maxIdx}
        aria-valuenow={numericValues ? Number(activeOption?.value) : activeIdx}
        aria-valuetext={activeOption?.label ?? value}
        className="effort-slider-track-hit"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onLostPointerCapture={handlePointerEnd}
        onKeyDown={handleKeyDown}
      >
        <div ref={railRef} className="effort-slider-track">
          <div className="effort-slider-fill" style={{ width: fillWidth }} />
          {options.map((opt, idx) => {
            const ratio = maxIdx > 0 ? idx / maxIdx : 0;
            const reached = ratio <= displayRatio;
            return (
              <span
                key={opt.value}
                className={`effort-slider-stop${reached ? " is-reached" : ""}`}
                style={{ left: posAt(ratio) }}
                aria-hidden="true"
              />
            );
          })}
          {isMax && maxPulseKey > 0 && (
            <span
              key={maxPulseKey}
              className="effort-slider-max-ring"
              style={{ left: posAt(snappedRatio) }}
              aria-hidden="true"
            />
          )}
          <span
            ref={thumbRef}
            className="effort-slider-thumb"
            style={{ left: posAt(displayRatio) }}
            aria-hidden="true"
          />
        </div>
      </div>
    </div>
  );
}
