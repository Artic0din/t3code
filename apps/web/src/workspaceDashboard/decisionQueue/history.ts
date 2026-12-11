import { parseDecisionDisposition } from "./feed";
import { learningWindowMs, type DecisionDisposition } from "./model";

export const decisionHistoryPrefix = "t3.workspace.decisions.v1.";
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

/** Brings back every dismissed, snoozed and handled decision. Sent receipts stay. */
export function restoreHiddenDecisions(storage: Storage): void {
  for (const item of readDecisionHistory(storage)) {
    if (item.type !== "sent") storage.removeItem(decisionHistoryPrefix + item.eventId);
  }
  announceHistoryChange(storage);
}
