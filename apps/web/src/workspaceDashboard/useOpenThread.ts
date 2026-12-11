import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import { useComposerDraftStore } from "../composerDraftStore";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { resolveActiveThreadRouteRef } from "../threadRoutes";

export const draftRowKey = (draftId: string) => "draft:" + draftId;

/** The chat on screen, and the sidebar row that stands for it. */
export function useOpenThread(threads: readonly EnvironmentThreadShell[]) {
  const target = useShownThreadRouteTarget().shownTarget;
  const draftId = target?.kind === "draft" ? target.draftId : null;
  const session = useComposerDraftStore((store) =>
    draftId === null ? null : store.getDraftSession(draftId),
  );
  const redirect = useComposerDraftStore((store) =>
    draftId === null ? null : store.getPromotedDraftRedirect(draftId),
  );
  const ref = resolveActiveThreadRouteRef(target, session, redirect);
  const rowKey = ref
    ? threadKey(resolveListedAncestorThreadRef(ref, threads))
    : draftId && draftRowKey(draftId);
  return { ref, draftId, rowKey, sentInPlace: session?.promotedTo != null };
}
