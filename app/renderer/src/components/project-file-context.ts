import { createContext, useContext } from "react";
import { isImagePath } from "@shared/image-files";
import { useTabStore } from "../stores/tab-store";
import { useViewerStore } from "../stores/viewer-store";

// Outside a project (including the companion window) keep the standalone viewers.
export function openStandaloneFile(path: string, name: string) {
  if (isImagePath(path)) return void useViewerStore.getState().openImageFile(path);
  useTabStore.getState().openTab({ id: "", type: "file", title: name, filePath: path });
}

export const ProjectHtmlContext = createContext<((html: string) => void) | null>(null);
export const ProjectFileContext = createContext(openStandaloneFile);
export const useProjectFile = () => useContext(ProjectFileContext);
