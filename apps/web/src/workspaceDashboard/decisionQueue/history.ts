import {
  parseDecisionAnswers,
  parseDecisionDisposition,
  postDecisionFeedback,
  type DecisionAnswer,
  type DecisionFeedback,
} from "./feed";
import { learningWindowMs, type DecisionDisposition } from "./model";

export const decisionHistoryPrefix = "t3.workspace.decisions.v1.";
const feedbackPrefix = "t3.workspace.decision-feedback.v1.";
const historyChange = "t3:decision-history-change";
const snapshots = new WeakMap<
  Storage,
  {
    readonly entries: ReadonlyMap<string, string>;
    readonly history: readonly DecisionDisposition[];
  }
>();

export function readDecisionHistory(storage: Storage): readonly DecisionDisposition[] {
  const entries = new Map<string, string>();
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(decisionHistoryPrefix)) continue;
    const value = storage.getItem(key);
    if (value !== null) entries.set(key, value);
  }

  const previous = snapshots.get(storage);
  if (
    previous?.entries.size === entries.size &&
    [...entries].every(([key, value]) => previous.entries.get(key) === value)
  ) {
    return previous.history;
  }

  const history: DecisionDisposition[] = [];
  for (const [key, value] of entries) {
    try {
      const item = parseDecisionDisposition(JSON.parse(value));
      if (item && key === decisionHistoryPrefix + item.eventId) history.push(item);
    } catch {
      // A malformed entry does not prevent other dispositions from loading.
    }
  }
  history.sort((left, right) => right.at - left.at || left.eventId.localeCompare(right.eventId));
  snapshots.set(storage, { entries, history });
  return history;
}

export function subscribeToDecisionHistory(storage: Storage | undefined, notify: () => void) {
  let target = storage;
  if (!target) {
    try {
      target = window.localStorage;
    } catch {
      // Storage can be unavailable, but focus can still refresh the queue clock.
    }
  }
  function onStorage(event: StorageEvent) {
    if (
      (event.storageArea === null || event.storageArea === target) &&
      (event.key === null || event.key.startsWith(decisionHistoryPrefix))
    ) {
      notify();
    }
  }
  function onLocalChange(event: Event) {
    if ((event as CustomEvent<Storage>).detail === target) notify();
  }
  window.addEventListener("storage", onStorage);
  window.addEventListener("focus", notify);
  window.addEventListener(historyChange, onLocalChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("focus", notify);
    window.removeEventListener(historyChange, onLocalChange);
  };
}

function announceHistoryChange(storage: Storage) {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(historyChange, { detail: storage }));
  }
}

export function persistDecisionDisposition(storage: Storage, item: DecisionDisposition): void {
  for (const old of readDecisionHistory(storage)) {
    const end = Math.max(old.at + learningWindowMs, old.type === "snoozed" ? old.until : 0);
    if (end <= item.at) storage.removeItem(decisionHistoryPrefix + old.eventId);
  }
  storage.setItem(decisionHistoryPrefix + item.eventId, JSON.stringify(item));
  announceHistoryChange(storage);
}

/** This device's answers with every other device's. A card brought back loses older answers. */
export function mergeDecisionHistory(
  local: readonly DecisionDisposition[],
  answers: readonly DecisionAnswer[],
): readonly DecisionDisposition[] {
  const restoredAt = new Map<string, number>();
  for (const { type, cardId, at } of answers) {
    if (type === "restored") restoredAt.set(cardId, Math.max(at, restoredAt.get(cardId) ?? -1));
  }
  const known = new Set(local.map((item) => item.eventId));
  return [
    ...local,
    ...answers.filter((item) => item.type !== "restored" && !known.has(item.eventId)),
  ].filter(
    (item): item is DecisionDisposition =>
      item.type === "sent" ||
      (item.type !== "restored" && item.at > (restoredAt.get(item.cardId) ?? -1)),
  );
}

/** Keeps an answer until the feed has it. */
export function queueDecisionFeedback(storage: Storage, item: DecisionFeedback): void {
  storage.setItem(feedbackPrefix + item.eventId, JSON.stringify(item));
}

function waitingFeedback(storage: Storage): readonly DecisionFeedback[] {
  return Array.from({ length: storage.length }, (_, index) => storage.key(index))
    .filter((key) => key?.startsWith(feedbackPrefix))
    .map((key) => JSON.parse(storage.getItem(key!)!) as DecisionFeedback)
    .sort((left, right) => left.at - right.at);
}

/** The answers the feed doesn't have yet. */
export function waitingAnswers(storage: Storage): readonly DecisionAnswer[] {
  return parseDecisionAnswers({
    version: 1,
    candidates: [],
    feedback: waitingFeedback(storage),
  });
}

/** Sends every kept answer, oldest first, and stops at the first that should be tried again. */
export async function flushDecisionFeedback(
  storage: Storage,
  path: string,
  origin: string,
  request = fetch,
): Promise<void> {
  for (const item of waitingFeedback(storage)) {
    const result = await postDecisionFeedback(path, origin, item, request);
    if (result === "retry") return;
    if (result === "refused") console.error("The decision feed refused an answer", item.eventId);
    storage.removeItem(feedbackPrefix + item.eventId);
  }
}

/** Brings back every dismissed, snoozed and handled decision. Sent receipts stay. */
export function restoreHiddenDecisions(storage: Storage): void {
  for (const item of readDecisionHistory(storage)) {
    if (item.type !== "sent") storage.removeItem(decisionHistoryPrefix + item.eventId);
  }
  announceHistoryChange(storage);
}
