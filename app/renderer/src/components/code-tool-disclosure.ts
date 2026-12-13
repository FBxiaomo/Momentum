import { createContext, useContext, useState } from "react";
import { useProcessDisclosure } from "./chat-process-disclosure";

// Only a Code execution process supplies this scope. Never retain arguments, output or prompts.
export const CodeToolDisclosureScope = createContext<string | null>(null);

export function useCodeToolDisclosure(kind: "group" | "tool", callId?: string): [boolean | undefined, (open: boolean) => void] {
  const scope = useContext(CodeToolDisclosureScope);
  const key = scope && callId ? JSON.stringify(["code-tool", scope, kind, callId]) : undefined;
  const saved = useProcessDisclosure(state => key ? state.expanded[key] : undefined);
  const [local, setLocal] = useState<boolean>();
  return [key ? saved : local, key ? open => useProcessDisclosure.getState().setOpen(key, open) : setLocal];
}
