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

/**
 * Every reply that was sent, with what hides each card now. `answers` are in the order the feed
 * got them, because devices' clocks differ. The last one for a card replaces this device's own.
 */
export function mergeDecisionHistory(
  local: readonly DecisionDisposition[],
  answers: readonly DecisionAnswer[],
): readonly DecisionDisposition[] {
  const own = new Map(local.map((item) => [item.eventId, item]));
  const sent = new Map<string, DecisionDisposition>();
  const latest = new Map<string, DecisionAnswer>();
  for (const item of answers) {
    if (item.type !== "sent") latest.set(item.cardId, own.get(item.eventId) ?? item);
    else if (!own.has(item.eventId)) sent.set(item.eventId, item);
  }
  return [
    ...local.filter((item) => item.type === "sent" || !latest.has(item.cardId)),
    ...sent.values(),
    ...[...latest.values()].flatMap((item) => (item.type === "restored" ? [] : [item])),
  ];
}

/** A poll can see an accepted restore while its receipt and an earlier refusal are still queued. */
export function withPendingAnswers(
  answers: readonly DecisionAnswer[],
  pending: readonly DecisionAnswer[],
) {
  const shown = new Set(answers.map((item) => item.eventId));
  const confirmed = new Set<string>();
  const newer = pending.toReversed().filter((item) => {
    if (shown.has(item.eventId)) {
      if (item.type !== "sent") confirmed.add(item.cardId);
      return false;
    }
    return item.type === "sent" || !confirmed.has(item.cardId);
  });
  return [...answers, ...newer.reverse()];
}

/** Keeps an answer until the feed has it. */
export function queueDecisionFeedback(storage: Storage, item: DecisionFeedback): void {
  storage.setItem(feedbackPrefix + item.eventId, JSON.stringify(item));
}

function waitingFeedback(storage: Storage): readonly DecisionFeedback[] {
  const items: DecisionFeedback[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(feedbackPrefix)) continue;
    try {
      items.push(JSON.parse(storage.getItem(key)!) as DecisionFeedback);
    } catch {
      // A malformed entry does not hold up the others.
    }
  }
  return items.sort((left, right) => left.at - right.at);
}

/** The answers the feed doesn't have yet. */
export function waitingAnswers(storage: Storage): readonly DecisionAnswer[] {
  return parseDecisionAnswers({
    version: 1,
    candidates: [],
    feedback: waitingFeedback(storage),
  });
}

export interface UnsentFeedback {
  /** How many answers may still be saved later. */
  readonly unsaved: number;
  /** The answers the feed will never accept. */
  readonly refused: readonly string[];
}

/** Sends every kept answer, oldest first, and says which still aren't saved. */
export async function flushDecisionFeedback(
  storage: Storage,
  path: string,
  origin: string,
  signal: AbortSignal,
  request = fetch,
): Promise<UnsentFeedback> {
  async function send() {
    const held = new Set<string>();
    const refused = new Map<string, string>();
    for (const item of waitingFeedback(storage)) {
      // A card's answers stay in order, because the feed's last one wins.
      if (held.has(item.cardId)) continue;
      const result = await postDecisionFeedback(path, origin, item, signal, request);
      if (result === "offline") break;
      if (result === "failed") {
        held.add(item.cardId);
        continue;
      }
      // A newer answer to the card replaces one the feed won't take.
      const replaced = refused.get(item.cardId);
      if (replaced) storage.removeItem(feedbackPrefix + replaced);
      refused.delete(item.cardId);
      if (result === "refused") refused.set(item.cardId, item.eventId);
      else storage.removeItem(feedbackPrefix + item.eventId);
    }
    return {
      unsaved: waitingFeedback(storage).length - refused.size,
      refused: [...refused.values()],
    };
  }
  // One window sends at a time, so no answer goes out twice.
  return globalThis.navigator?.locks
    ? navigator.locks.request("t3.workspace.decision-feedback", { signal }, send)
    : send();
}

export function discardFeedback(storage: Storage, eventIds: readonly string[]): void {
  for (const eventId of eventIds) storage.removeItem(feedbackPrefix + eventId);
}

/** Brings these cards back if they were dismissed, snoozed or handled. Sent receipts stay. */
export function restoreHiddenDecisions(storage: Storage, cardIds: ReadonlySet<string>): void {
  for (const item of readDecisionHistory(storage)) {
    if (item.type !== "sent" && cardIds.has(item.cardId)) {
      storage.removeItem(decisionHistoryPrefix + item.eventId);
    }
  }
  announceHistoryChange(storage);
}
