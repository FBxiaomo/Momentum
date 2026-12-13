import { create } from "zustand";

/** Renderer memory only: switching tabs retains intent; restarting restores defaults. */
export const useProcessDisclosure = create<{
  expanded: Record<string, boolean>;
  setOpen: (key: string, open: boolean) => void;
  toggle: (key: string, defaultOpen?: boolean) => void;
  close: (key: string) => void;
}>((set, get) => ({
  expanded: {},
  close: (key) => set(state => {
    if (state.expanded[key] === undefined) return state;
    const expanded = { ...state.expanded };
    delete expanded[key];
    return { expanded };
  }),
  setOpen: (key, open) => set(state => {
    if (state.expanded[key] === open) return state;
    const expanded = { ...state.expanded, [key]: open };
    const keys = Object.keys(expanded);
    if (keys.length > 300) delete expanded[keys[0]!];
    return { expanded };
  }),
  toggle: (key, defaultOpen = false) => get().setOpen(key, !(get().expanded[key] ?? defaultOpen)),
}));
