import { THINKING_LABEL_KEYS, type ThinkingLevelValue } from "@shared/thinking-levels";
import { uiText } from "./i18n";

/** 前端可选的 5 档思考强度（去掉关闭与极低，仅保留低 → 最高） */
export const UI_THINKING_ORDER = ["low", "medium", "high", "xhigh", "max"] as const;

export type UiThinkingLevelValue = (typeof UI_THINKING_ORDER)[number];

export function thinkingLevelLabel(level: string): string {
  return Object.hasOwn(THINKING_LABEL_KEYS, level)
    ? uiText(THINKING_LABEL_KEYS[level as ThinkingLevelValue]) : level;
}

export function thinkingLevelOptions(available?: readonly string[] | null) {
  const filtered = available?.length
    ? UI_THINKING_ORDER.filter(level => available.includes(level))
    : [];
  const source = filtered.length > 0 ? filtered : UI_THINKING_ORDER;
  return source.map(value => ({ value, label: thinkingLevelLabel(value) }));
}
