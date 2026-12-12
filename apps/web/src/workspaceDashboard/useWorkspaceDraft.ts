import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { useRouter } from "@tanstack/react-router";
import { sortScopedProjectsForSidebar } from "../components/Sidebar.logic";
import {
  type DraftId,
  useComposerDraftStore,
  readComposerDraftPrompt,
} from "../composerDraftStore";
import { useComposerHandleContext } from "../composerHandleContext";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useProjects, useQuietThreadShells } from "../state/entities";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "../threadRoutes";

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
  async function attachOnceShown(target: DraftId | ScopedThreadRef, files: File[]) {
    for (;;) {
      // Read on each try: the draft can move to another machine meanwhile.
      const draft =
        typeof target === "string"
          ? useComposerDraftStore.getState().getDraftSession(target)
          : target;
      if (!draft || composer?.current?.attachFilesToThread(draft, files)) return;
      const shown = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
      await new Promise<void>((resolve) => {
        if (
          (shown?.kind === "draft" && shown.draftId === target) ||
          (shown?.kind === "server" &&
            typeof target !== "string" &&
            shown.threadRef.threadId === target.threadId &&
            shown.threadRef.environmentId === target.environmentId)
        ) {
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
    defaultProject,
    openFriday: async (ref: ScopedThreadRef, prompt: string, files: File[]) => {
      const thread = threads.find(
        (item) => item.id === ref.threadId && item.environmentId === ref.environmentId,
      );
      if (!thread || thread.archivedAt != null || thread.deletedAt != null) return null;
      const existing = readComposerDraftPrompt(ref);
      const next = existing ? [existing, prompt].join("\n\n") : prompt;
      if (prompt) useComposerDraftStore.getState().setPrompt(ref, next);
      try {
        await router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(ref),
        });
      } catch (error) {
        if (prompt && readComposerDraftPrompt(ref) === next)
          useComposerDraftStore.getState().setPrompt(ref, existing ?? "");
        throw error;
      }
      if (files.length) void attachOnceShown(ref, files);
      return ref;
    },
    openDraft: async (prompt?: string, files: File[] = []) => {
      if (!destination) return null;
      const opened = await handleNewThread(destination, prompt ? { prompt } : undefined);
      if (opened && files.length > 0) {
        void attachOnceShown(opened.draftId, files);
      }
      return opened;
    },
  };
}
