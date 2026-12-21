import { create } from "zustand";

export type IssueStatus = "open" | "fixed";

export interface IssueItem {
  id: string;
  title: string;
  module: string;
  status: IssueStatus;
  createdAt: number;
}

interface IssueState {
  projectPath: string;
  loadError: boolean;
  issues: IssueItem[];
  load: (projectPath: string) => Promise<void>;
  add: (projectPath: string, title: string, module: string) => Promise<void>;
  setStatus: (projectPath: string, id: string, status: IssueStatus) => Promise<void>;
  update: (projectPath: string, id: string, patch: { title?: string; module?: string }) => Promise<void>;
  remove: (projectPath: string, id: string) => Promise<void>;
}

let loadRequest = 0;

export const useIssueStore = create<IssueState>((set, get) => ({
  projectPath: "",
  loadError: false,
  issues: [],

  load: async (projectPath) => {
    const request = ++loadRequest;
    if (get().projectPath !== projectPath) set({ projectPath, issues: [], loadError: false });
    if (!projectPath) return;
    try {
      const issues = await window.electronAPI.issue.list(projectPath);
      if (request === loadRequest) set({ issues, loadError: false });
    } catch (error) {
      if (request !== loadRequest) return;
      console.error("[issue] Could not read project issues", error);
      set({ loadError: true });
    }
  },

  add: async (projectPath, title, module) => {
    if (!projectPath) return;
    await window.electronAPI.issue.add(projectPath, title, module);
    if (get().projectPath === projectPath) await get().load(projectPath);
  },

  setStatus: async (projectPath, id, status) => {
    if (!projectPath) return;
    await window.electronAPI.issue.setStatus(projectPath, id, status);
    if (get().projectPath === projectPath) await get().load(projectPath);
  },

  update: async (projectPath, id, patch) => {
    if (!projectPath) return;
    await window.electronAPI.issue.update(projectPath, id, patch);
    if (get().projectPath === projectPath) await get().load(projectPath);
  },

  remove: async (projectPath, id) => {
    if (!projectPath) return;
    await window.electronAPI.issue.delete(projectPath, id);
    if (get().projectPath === projectPath) await get().load(projectPath);
  },
}));
