import { useLayoutEffect, useRef, type ReactNode } from "react";
import { uiText } from "../lib/i18n";
import { motionAllowed, motionTiming } from "../lib/material-motion";

export interface MessageEditOrigin {
  width: number;
  height: number;
  borderRadius: string;
  backgroundColor: string;
}

function bubbleFrames(origin: MessageEditOrigin) {
  const inlineSize = `${origin.width}px`;
  const blockSize = `${origin.height}px`;
  return {
    shape: { inlineSize, blockSize, borderRadius: origin.borderRadius },
    color: { backgroundColor: origin.backgroundColor, borderColor: "transparent" },
    clipPath: `inset(0 0 calc(100% - ${blockSize}) calc(100% - ${inlineSize}) round ${origin.borderRadius})`,
  };
}

export function MessageEditComposer({ draft, onDraftChange, onSubmit, onCancel, disabledReason, origin, children }: {
  draft: string;
  onDraftChange: (value: string) => void;
  onSubmit: (text: string) => void;
  onCancel: () => void;
  disabledReason?: string;
  origin?: MessageEditOrigin;
  children?: ReactNode;
}): JSX.Element {
  const surfaceRef = useRef<HTMLSpanElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const animations = useRef<Animation[]>([]);
  const closing = useRef(false);

  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    const content = contentRef.current;
    closing.current = false;
    if (surface && content && origin?.width && origin.height && motionAllowed(surface)) {
      const { spatialFast, effectsDefault } = motionTiming(surface);
      const { borderRadius, backgroundColor, borderColor } = getComputedStyle(surface);
      const bubble = bubbleFrames(origin);
      // 表面沿右上角展开：空间形变走 Fast Spatial 弹簧，底色与透明度走 Default Effects（零过冲）。
      animations.current = [
        surface.animate([bubble.shape, { inlineSize: "100%", blockSize: "100%", borderRadius }], spatialFast),
        surface.animate([bubble.color, { backgroundColor, borderColor }], effectsDefault),
        content.animate([{ clipPath: bubble.clipPath }, { clipPath: `inset(0 0 0 0 round ${borderRadius})` }], spatialFast),
        content.animate([{ opacity: 0.45 }, { opacity: 1 }], effectsDefault),
      ];
    }
    return () => {
      animations.current.forEach(animation => animation.cancel());
      animations.current = [];
    };
  }, [origin]);

  const requestCancel = () => {
    if (closing.current) return;
    closing.current = true;
    const surface = surfaceRef.current;
    const content = contentRef.current;
    if (!surface || !content || !origin?.width || !origin.height || !motionAllowed(surface)) {
      onCancel();
      return;
    }

    // 从当前画面收起，避免展开到一半取消时先跳到终点。
    const { width, height } = surface.getBoundingClientRect();
    const { borderRadius, backgroundColor, borderColor } = getComputedStyle(surface);
    const { clipPath, opacity } = getComputedStyle(content);
    const bubble = bubbleFrames(origin);
    const { exit } = motionTiming(surface);
    const timing = { ...exit, fill: "forwards" as const };
    animations.current.forEach(animation => animation.cancel());
    const collapse = surface.animate([
      { inlineSize: `${width}px`, blockSize: `${height}px`, borderRadius },
      bubble.shape,
    ], timing);
    animations.current = [
      collapse,
      surface.animate([{ backgroundColor, borderColor }, bubble.color], timing),
      content.animate([
        { clipPath: clipPath === "none" ? `inset(0 0 0 0 round ${borderRadius})` : clipPath },
        { clipPath: bubble.clipPath },
      ], timing),
      content.animate([{ opacity }, { opacity: 0 }], { ...timing, duration: timing.duration * 0.7 }),
    ];
    void collapse.finished.then(() => {
      if (animations.current[0] === collapse) onCancel();
    }, () => {
      // 切换消息或卸载会取消动画，过期回调不再关闭编辑器。
    });
  };

  const text = draft.trim();
  const canSend = Boolean(text && !disabledReason);
  return (
    <form
      className="message-edit-composer"
      aria-label={uiText("ui.ChatPanel.editMessage2")}
      onSubmit={event => { event.preventDefault(); if (canSend && !closing.current) onSubmit(text); }}
      onKeyDown={event => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        requestCancel();
      }}
    >
      <span className="message-edit-surface" ref={surfaceRef} aria-hidden="true" />
      <div className="message-edit-content" ref={contentRef}>
        {children}
        <textarea
          autoFocus
          rows={2}
          aria-label={uiText("ui.ChatPanel.editMessage2")}
          placeholder={uiText("ui.ChatPanel.editMessage")}
          value={draft}
          onChange={event => { if (!closing.current) onDraftChange(event.target.value); }}
          onKeyDown={event => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
          className="message-edit-input selectable"
        />
        <div className="message-edit-actions">
          <button type="button" className="settings-action settings-action--compact" data-tone="quiet" onClick={requestCancel}>
            {uiText("common.cancel")}
          </button>
          <button type="submit" className="settings-action settings-action--compact btn-accent" disabled={!canSend}
            title={disabledReason} aria-label={uiText("ui.ChatPanel.sendEditedMessage")}>
            {uiText("ui.AskUserCard.send")}
          </button>
        </div>
      </div>
    </form>
  );
}
