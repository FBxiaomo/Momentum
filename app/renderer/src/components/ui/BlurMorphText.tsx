import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { motionAllowed, motionTiming } from "../../lib/material-motion";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export interface BlurMorphTextProps {
  /** 要展示的文本；值变化时触发柔焦模糊交叉变换与宽度物理弹簧过渡 */
  text: string;
  /** 附加到外层容器的样式类 */
  className?: string;
  /** 同时用于新旧文字层，让分隔符等附属内容跟随对应文字一起切换。 */
  renderText?: (text: string) => ReactNode;
}

/**
 * GPT 风格柔焦模糊变换文字原语（遵守 M3 Expressive Motion Physics）：
 * - 空间属性（容器宽度、新文字微位移/缩放）使用 Fast Spatial 物理弹簧，可随时中断接力；
 * - 效果属性（模糊滤镜与透明度）使用 Default Effects / Exit 临界阻尼曲线，严格零过冲；
 * - 首次挂载不播放动画，prefers-reduced-motion 下静默切换。
 */
export function BlurMorphText({ text, className, renderText }: BlurMorphTextProps) {
  const [renderedText, setRenderedText] = useState(text);
  const [outgoing, setOutgoing] = useState<{ id: number; text: string } | null>(null);

  const containerRef = useRef<HTMLSpanElement>(null);
  const incomingRef = useRef<HTMLSpanElement>(null);
  const outgoingRef = useRef<HTMLSpanElement>(null);

  const seqRef = useRef(0);
  const lastWidthRef = useRef<number | null>(null);
  const pendingFromWidthRef = useRef<number | null>(null);
  const activeAnimsRef = useRef<Animation[]>([]);
  const mountedRef = useRef(false);

  // 文本变化前先捕获当前实时宽度（支持动画中途打断接力），再切换到新文本并保留旧文本叠层
  useIsomorphicLayoutEffect(() => {
    const container = containerRef.current;
    if (!mountedRef.current) {
      mountedRef.current = true;
      if (container) lastWidthRef.current = container.getBoundingClientRect().width;
      return;
    }
    if (text === renderedText) {
      if (container && activeAnimsRef.current.length === 0) {
        lastWidthRef.current = container.getBoundingClientRect().width;
      }
      return;
    }

    // 动画中途被打断时取当前实时宽度无缝接力；静止状态直接取上次稳定宽度
    const currentWidth = activeAnimsRef.current.length > 0 && container
      ? container.getBoundingClientRect().width
      : (lastWidthRef.current ?? container?.getBoundingClientRect().width ?? null);
    activeAnimsRef.current.forEach((a) => a.cancel());
    activeAnimsRef.current = [];

    if (!container || !motionAllowed(container)) {
      pendingFromWidthRef.current = null;
      setOutgoing(null);
      setRenderedText(text);
      return;
    }

    pendingFromWidthRef.current = currentWidth;
    seqRef.current += 1;
    setOutgoing({ id: seqRef.current, text: renderedText });
    setRenderedText(text);
  }, [text, renderedText]);

  // 新旧双层挂载到 DOM 后，同步启动宽度弹簧 + 旧字柔焦淡出 + 新字柔焦聚焦
  useIsomorphicLayoutEffect(() => {
    const container = containerRef.current;
    const incomingEl = incomingRef.current;
    const outgoingEl = outgoingRef.current;
    if (!container || !incomingEl) return;

    if (!outgoing) {
      lastWidthRef.current = container.getBoundingClientRect().width;
      return;
    }

    const fromWidth = pendingFromWidthRef.current;
    pendingFromWidthRef.current = null;

    if (!motionAllowed(container)) {
      setOutgoing(null);
      lastWidthRef.current = container.getBoundingClientRect().width;
      return;
    }

    const toWidth = container.getBoundingClientRect().width;
    const { spatialFast, effectsDefault, exit } = motionTiming(container);
    const anims: Animation[] = [];

    // 1. 显示区域宽度弹簧（Spatial Fast：弹性伸缩，支持随时中断）
    if (fromWidth !== null && Math.abs(toWidth - fromWidth) > 0.5) {
      anims.push(
        container.animate(
          [{ width: `${fromWidth}px` }, { width: `${toWidth}px` }],
          { ...spatialFast, fill: "none" },
        ),
      );
    }

    // 2. 旧文字原地柔焦淡出（Exit 退场曲线，快速收尾零过冲）
    if (outgoingEl) {
      anims.push(
        outgoingEl.animate(
          [
            { opacity: 1, filter: "blur(0px)", transform: "translateY(0px) scale(1)" },
            { opacity: 0, filter: "blur(4px)", transform: "translateY(-2px) scale(0.94)" },
          ],
          { ...exit, fill: "forwards" },
        ),
      );
    }

    // 3. 新文字柔焦聚焦入场（严格拆分：位移/缩放走 Spatial Fast，模糊/透明度走 Default Effects）
    anims.push(
      incomingEl.animate(
        [
          { transform: "translateY(2.5px) scale(0.94)" },
          { transform: "translateY(0px) scale(1)" },
        ],
        { ...spatialFast, fill: "both" },
      ),
      incomingEl.animate(
        [
          { opacity: 0, filter: "blur(4px)" },
          { opacity: 1, filter: "blur(0px)" },
        ],
        { ...effectsDefault, fill: "both" },
      ),
    );

    activeAnimsRef.current = anims;
    const currentId = outgoing.id;
    let cancelled = false;

    void Promise.allSettled(anims.map((a) => a.finished)).then(() => {
      if (cancelled || seqRef.current !== currentId) return;
      activeAnimsRef.current = [];
      setOutgoing((prev) => (prev?.id === currentId ? null : prev));
      if (containerRef.current) {
        lastWidthRef.current = containerRef.current.getBoundingClientRect().width;
      }
    });

    return () => {
      cancelled = true;
      anims.forEach((a) => a.cancel());
      if (activeAnimsRef.current === anims) {
        activeAnimsRef.current = [];
      }
    };
  }, [outgoing, renderedText]);

  return (
    <span
      ref={containerRef}
      className={className ? `blur-morph-text ${className}` : "blur-morph-text"}
      data-morphing={outgoing ? "" : undefined}
    >
      {outgoing && (
        <span ref={outgoingRef} className="blur-morph-outgoing" aria-hidden="true">
          {renderText ? renderText(outgoing.text) : outgoing.text}
        </span>
      )}
      <span ref={incomingRef} className="blur-morph-incoming">
        {renderText ? renderText(renderedText) : renderedText}
      </span>
    </span>
  );
}
