import type { EnvironmentId, ScopedProjectRef, ThreadId } from "@t3tools/contracts";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { useRouter } from "@tanstack/react-router";
import { sortScopedProjectsForSidebar } from "../components/Sidebar.logic";
import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { useComposerHandleContext } from "../composerHandleContext";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useProjects, useQuietThreadShells } from "../state/entities";
import { resolveThreadRouteTarget } from "../threadRoutes";

import { isWorkspaceProject } from "./model";

export const fridayComposerId = "workspace-friday-prompt";

export function useWorkspaceDraft(projectRef?: ScopedProjectRef) {
  const projects = useProjects();
  const threads = useQuietThreadShells();
  const handleNewThread = useNewThreadHandler();
  const composer = useComposerHandleContext();
  const router = useRouter();
  const defaultProject = sortScopedProjectsForSidebar(
    projects.filter(isWorkspaceProject),
    threads,
    "updated_at",
  )[0];
  const destination =
    projectRef ??
    (defaultProject && scopeProjectRef(defaultProject.environmentId, defaultProject.id));

  /** The draft's composer mounts after its route. A user who leaves first finds the files later. */
  async function attachOnceShown(
    environmentId: EnvironmentId,
    { draftId, threadId }: { readonly draftId: DraftId; readonly threadId: ThreadId },
    files: File[],
  ) {
    while (useComposerDraftStore.getState().getDraftSession(draftId)) {
      if (composer?.current?.attachFilesToThread({ environmentId, threadId }, files)) return;
      const shown = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
      await new Promise<void>((resolve) => {
        if (shown?.kind === "draft" && shown.draftId === draftId) {
          requestAnimationFrame(() => resolve());
          return;
        }
        const unsubscribe = router.subscribe("onRendered", () => {
          unsubscribe();
          resolve();
        });
      });
    }
  }

  return {
    destination,
    openDraft: async (prompt?: string, files: File[] = []) => {
      if (!destination) return null;
      const opened = await handleNewThread(destination, prompt ? { prompt } : undefined);
      if (opened && files.length > 0) {
        void attachOnceShown(destination.environmentId, opened, files);
      }
      return opened;
    },
  };
}
