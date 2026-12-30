import { usePrefersReducedMotion } from "../../lib/use-prefers-reduced-motion";
import { useEffect, useMemo, useRef, useState } from "react";

export interface TypewriterGreetingProps {
  /** 要流式打出的完整欢迎文案 */
  text: string;
  className?: string;
}

/**
 * 计算当前字符出现前的等待间隔（ms）：
 * - 前 2~3 个字刻意放慢，营造落笔停顿感；
 * - 后续字符迅速提速，流式倾泻而出；遇到逗号/破折号略作自然停顿。
 */
function charDelayMs(index: number, prevChar: string | undefined, isAscii: boolean): number {
  if (index === 0) return 140;
  if (index === 1) return 125;
  if (index === 2) return 105;
  if (index === 3) return 58;
  if (prevChar === "，" || prevChar === "," || prevChar === "—") return 85;
  return isAscii ? 22 : 30;
}

/**
 * 新会话空态流式打字机欢迎语：
 * - 前 2~3 个字偏慢，后段流畅提速；
 * - 伴随精致竖线光标，打字完成后轻闪收尾并平滑淡出；
 * - prefers-reduced-motion 开启时直接呈现完整文案。
 */
export function TypewriterGreeting({ text, className }: TypewriterGreetingProps): JSX.Element {
  const chars = useMemo(() => Array.from(text), [text]);
  const completed = useRef<string | null>(null);
  const reduceMotion = usePrefersReducedMotion();
  const [count, setCount] = useState(() => (reduceMotion ? chars.length : 0));
  const [cursorFaded, setCursorFaded] = useState(() => reduceMotion);

  useEffect(() => {
    if (reduceMotion || completed.current === text || document.documentElement.dataset.perfTier === "lite") {
      completed.current = text;
      setCount(chars.length);
      setCursorFaded(true);
      return;
    }

    completed.current = null;
    setCount(0);
    setCursorFaded(false);

    let timer: ReturnType<typeof setTimeout> | null = null;
    let fadeTimer: ReturnType<typeof setTimeout> | null = null;
    let current = 0;

    const step = () => {
      if (current >= chars.length) {
        completed.current = text;
        // 打完后光标轻闪片刻再平滑淡出，保持最终画面极简
        fadeTimer = setTimeout(() => setCursorFaded(true), 1200);
        return;
      }
      const ch = chars[current] ?? "";
      const prev = current > 0 ? chars[current - 1] : undefined;
      const delay = charDelayMs(current, prev, ch.charCodeAt(0) < 128);
      timer = setTimeout(() => {
        current += 1;
        setCount(current);
        step();
      }, delay);
    };

    step();

    return () => {
      if (timer !== null) clearTimeout(timer);
      if (fadeTimer !== null) clearTimeout(fadeTimer);
    };
  }, [chars, reduceMotion, text]);

  const done = count >= chars.length;

  return (
    <div className={className ? `chat-empty-greeting ${className}` : "chat-empty-greeting"} aria-label={text}>
      <span aria-hidden="true">
        {chars.slice(0, count).join("")}
        {!reduceMotion && (
          <span className={`chat-empty-caret${done ? " is-done" : ""}${cursorFaded ? " is-faded" : ""}`} />
        )}
      </span>
    </div>
  );
}
