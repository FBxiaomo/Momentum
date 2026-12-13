import { createContext } from "react";

// 只影响当前会话树的展示，Mlin 和独立预览始终使用默认的完整视图。
export const WorkView = createContext<{ onInspect?: () => void } | null>(null);
export const readOnlyWorkView = {};
export const WorkAnswers = createContext<ReadonlyMap<string, string> | undefined>(undefined);
