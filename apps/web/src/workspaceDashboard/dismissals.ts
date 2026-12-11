/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { toastManager } from "../components/ui/toast";
import { randomUUID } from "../lib/utils";
import type { DecisionDisposition, DismissReason } from "./decisionQueue";
import {
  decisionFeedback,
  postDecisionFeedback,
  restoredFeedback,
  type DecisionFeedback,
} from "./decisionQueue/feed";
import {
  decisionHistoryPrefix,
  persistDecisionDisposition,
  readDecisionHistory,
} from "./decisionQueue/history";
import { feedOrigin } from "./feedOrigin";
import type { Space } from "./model";

async function tellFeed(item: DecisionFeedback) {
  const path = import.meta.env.VITE_WORKSPACE_DECISION_FEEDBACK_PATH;
  const origin = path && (await feedOrigin());
  if (origin) await postDecisionFeedback(path, origin, item, new AbortController().signal);
}

/** The ID a live request goes by in the decision feed. */
export function requestCardId({ project, ref, requestId }: Space["waiting"][number]) {
  return JSON.stringify([project.environmentId, project.id, ref.threadId, requestId]);
}

/** Keeps why a live request was dismissed. The agent isn't told. */
export function saveDismissal(
  request: Space["waiting"][number],
  reason: DismissReason,
  note: string,
) {
  const cardId = requestCardId(request);
  const trimmed = note.trim().slice(0, 1_024);
  const item: DecisionDisposition = {
    type: "dismissed",
    eventId: randomUUID(),
    cardId,
    scope: {
      environmentId: request.project.environmentId,
      projectId: request.project.id,
      threadId: request.ref.threadId,
    },
    kind: "decision",
    identities: [cardId],
    reason,
    ...(trimmed ? { note: trimmed } : {}),
    at: Date.now(),
  };
  persistDecisionDisposition(window.localStorage, item);
  void tellFeed(decisionFeedback(item));
}

/** Brings back a card that was dismissed, snoozed or marked handled. */
export function restoreCard(cardId: string) {
  const items = readDecisionHistory(window.localStorage).filter(
    (item) => item.cardId === cardId && item.type !== "sent",
  );
  for (const item of items) {
    const key = decisionHistoryPrefix + item.eventId;
    window.localStorage.removeItem(key);
    // The queue listens for other tabs. This tab's own removal has to look the same.
    window.dispatchEvent(new StorageEvent("storage", { key, storageArea: window.localStorage }));
  }
  const [latest] = items;
  if (latest) void tellFeed(restoredFeedback(latest, Date.now(), randomUUID()));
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
