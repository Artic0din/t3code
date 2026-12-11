/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { toastManager } from "../components/ui/toast";
import type { Space } from "./model";

/** The ID a live request goes by in the decision feed. */
export function requestCardId({ ref, thread, requestId }: Space["waiting"][number]) {
  return JSON.stringify([ref.environmentId, thread.projectId, ref.threadId, requestId]);
}

/** A live request as a card the decision feed can be told about. */
export function requestFeedCard(request: Space["waiting"][number]) {
  const key = requestCardId(request);
  return {
    key,
    scope: { ...request.ref, projectId: request.thread.projectId },
    identities: [key],
    candidate: { kind: "decision" },
  } as const;
}

export function offerUndo(title: string, undo: () => void) {
  const id = toastManager.add({
    type: "info",
    title,
    actionProps: {
      children: "Undo",
      onClick: () => {
        toastManager.close(id);
        undo();
      },
    },
  });
}
