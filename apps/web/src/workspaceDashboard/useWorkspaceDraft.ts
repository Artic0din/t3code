import type { ScopedProjectRef } from "@t3tools/contracts";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { sortScopedProjectsForSidebar } from "../components/Sidebar.logic";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useProjects, useQuietThreadShells } from "../state/entities";

import { isWorkspaceProject } from "./model";

export const fridayComposerId = "workspace-friday-prompt";

export function useWorkspaceDraft(projectRef?: ScopedProjectRef) {
  const projects = useProjects();
  const threads = useQuietThreadShells();
  const handleNewThread = useNewThreadHandler();
  const defaultProject = sortScopedProjectsForSidebar(
    projects.filter(isWorkspaceProject),
    threads,
    "updated_at",
  )[0];
  const destination =
    projectRef ??
    (defaultProject && scopeProjectRef(defaultProject.environmentId, defaultProject.id));
  return {
    destination,
    openDraft: async (prompt?: string, files: File[] = []) => {
      if (!destination) return null;
      const ref = destination;
      const opened = await handleNewThread(ref, prompt ? { prompt } : undefined);
      if (opened && files.length > 0) {
        useSidebarPendingFileDropStore.getState().queuePendingFileDrop({
          threadRef: { environmentId: ref.environmentId, threadId: opened.threadId },
          files,
        });
      }
      return opened;
    },
  };
}
