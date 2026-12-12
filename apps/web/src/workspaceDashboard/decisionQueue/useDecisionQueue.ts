import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { randomUUID } from "../../lib/utils";

import { feedOrigin } from "../feedOrigin";
import { withSendLock } from "../sendLock";
import {
  decisionFeedback,
  loadDecisionFeed,
  reserveReply,
  postDecisionFeedback,
  restoredFeedback,
  type DecisionFeed,
  type DecisionFeedback,
} from "./feed";
import {
  discardFeedback,
  flushDecisionFeedback,
  mergeDecisionHistory,
  persistDecisionDisposition,
  queueDecisionFeedback,
  readDecisionHistory,
  restoreHiddenDecisions,
  subscribeToDecisionHistory,
  waitingAnswers,
  withPendingAnswers,
  type UnsentFeedback,
} from "./history";
import {
  buildDecisionQueue,
  decisionKey,
  decisionRevision,
  isRefused,
  nextDecisionWake,
  overlaps,
  type DecisionCandidate,
  type DecisionDisposition,
  type DismissReason,
  type OpenDecisionCard,
  type SendDecisionHandoff,
} from "./model";
import { claimSend, writePendingSend } from "./pendingSend";

const noCandidates: readonly DecisionCandidate[] = [];
const noAnswers: DecisionFeed["answers"] = [];
const nothingUnsent: UnsentFeedback = { unsaved: 0, refused: [] };
const noHistory: readonly DecisionDisposition[] = [];
const unavailable = "This decision has changed or is no longer open.";

export function sendLockName(cardKey: string) {
  return "t3.workspace.decision.send." + cardKey;
}

export interface UseDecisionQueueOptions {
  readonly candidates?: readonly DecisionCandidate[];
  readonly feedPath?: string;
  readonly feedbackPath?: string;
  readonly sendHandoff?: SendDecisionHandoff;
  readonly storage?: Storage;
}

export interface DecisionQueueActions {
  readonly canSend: boolean;
  readonly unsavedReceipts: ReadonlySet<string>;
  readonly dismiss: (card: OpenDecisionCard, reason: DismissReason, note?: string) => void;
  readonly snooze: (card: OpenDecisionCard, until: number) => void;
  readonly markHandled: (card: OpenDecisionCard) => void;
  /** `seen` is the ID of the unsent reply the user was shown. */
  readonly send: (card: OpenDecisionCard, text: string, seen?: string) => Promise<void>;
}

type AnsweredCard = Pick<OpenDecisionCard, "key" | "scope" | "identities"> & {
  readonly candidate: Pick<DecisionCandidate, "kind">;
};

type DispositionAction =
  | { readonly type: "dismissed"; readonly reason: DismissReason; readonly note?: string }
  | { readonly type: "snoozed"; readonly until: number }
  | { readonly type: "handled" }
  | { readonly type: "sent"; readonly messageId: string; readonly title: string };

function loadHistory(storage: Storage | undefined) {
  try {
    return readDecisionHistory(storage ?? window.localStorage);
  } catch {
    return noHistory;
  }
}

function loadWaiting(storage: Storage | undefined) {
  try {
    return waitingAnswers(storage ?? window.localStorage);
  } catch {
    return noAnswers;
  }
}

async function sendWaiting(
  storage: Storage | undefined,
  path: string | undefined,
  signal: AbortSignal,
): Promise<UnsentFeedback> {
  if (!path) return nothingUnsent;
  try {
    const target = storage ?? window.localStorage;
    const origin = await feedOrigin();
    if (origin === null) return { unsaved: waitingAnswers(target).length, refused: [] };
    return await flushDecisionFeedback(target, path, origin, signal);
  } catch {
    // Stopped, or this device can't keep answers, so none are waiting.
    return nothingUnsent;
  }
}

async function keepFeedback(
  storage: Storage | undefined,
  path: string,
  items: readonly DecisionFeedback[],
) {
  try {
    for (const item of items) queueDecisionFeedback(storage ?? window.localStorage, item);
  } catch (error) {
    // This device can't keep the answers, so this is their only chance to be sent.
    console.error("Couldn’t keep answers for the decision feed", error);
    const origin = await feedOrigin();
    if (origin === null) return;
    const { signal } = new AbortController();
    for (const item of items) await postDecisionFeedback(path, origin, item, signal);
  }
}

/** Runs `task` one at a time. Asking again while it runs makes it run once more afterwards. */
function oneAtATime(task: () => Promise<void>) {
  let running = false;
  let again = false;
  return async () => {
    again = true;
    if (running) return;
    running = true;
    try {
      while (again) {
        again = false;
        await task();
      }
    } finally {
      running = false;
    }
  };
}

async function whileSending(pending: Set<string>, key: string, send: () => Promise<void>) {
  pending.add(key);
  try {
    await send();
  } finally {
    pending.delete(key);
  }
}

export function useDecisionQueue({
  candidates: providedCandidates = noCandidates,
  feedPath,
  feedbackPath,
  sendHandoff,
  storage,
}: UseDecisionQueueOptions = {}) {
  const [feed, setFeed] = useState<{
    readonly path: string;
    readonly candidates: DecisionFeed["candidates"];
    readonly answers: DecisionFeed["answers"];
    /** This device's answers when the feed was read. Any since then are newer. */
    readonly known: ReadonlySet<string>;
  }>();
  const [outOfDate, setOutOfDate] = useState(false);
  const [unsent, setUnsent] = useState(nothingUnsent);
  const refreshNow = useRef<(() => void) | undefined>(undefined);
  const [now, setNow] = useState(Date.now);
  const stored = useSyncExternalStore(
    (notify) =>
      subscribeToDecisionHistory(storage, () => {
        setNow(Date.now());
        notify();
      }),
    () => loadHistory(storage),
    () => noHistory,
  );
  const [volatile, setVolatile] = useState<readonly DecisionDisposition[]>(noHistory);
  const inFlight = useRef(new Set<string>());
  const candidates =
    feed && feed.path === feedPath
      ? [...providedCandidates, ...feed.candidates]
      : providedCandidates;
  function newestAnswers(local: readonly DecisionDisposition[]) {
    if (!feed || feed.path !== feedPath) return noAnswers;
    const since = local.filter((item) => !feed.known.has(item.eventId));
    return [...feed.answers, ...since.toReversed()]; // history is newest first
  }
  const history = mergeDecisionHistory([...volatile, ...stored], newestAnswers(stored));
  const cards = buildDecisionQueue(candidates, history, now);
  const open = new Set(cards.map((card) => card.key));
  const hidden = buildDecisionQueue(
    candidates,
    history.filter((item) => item.type === "sent"),
    now,
  ).flatMap((card) => (card.status === "open" && !open.has(card.key) ? [card] : []));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the configured HTTP feed while mounted and after each answer, and aborts on path changes or unmount
  useEffect(() => {
    if (!feedPath && !feedbackPath) return;
    const controller = new AbortController();
    const { signal } = controller;
    const send = oneAtATime(async () => {
      const left = await sendWaiting(storage, feedbackPath, signal);
      if (!signal.aborted) setUnsent(left);
    });
    const read = oneAtATime(async () => {
      if (!feedPath) return;
      // The feed may not show these yet, and they are newer than what it does show.
      const waiting = loadWaiting(storage);
      const known = new Set(loadHistory(storage).map((item) => item.eventId));
      const origin = await feedOrigin();
      const entries = origin === null ? null : await loadDecisionFeed(feedPath, origin, signal);
      if (signal.aborted) return;
      setOutOfDate(entries === null);
      // A failed poll keeps the open cards, and any reply being typed in them.
      if (entries === null) return;
      const pending = new Map(
        [...waiting, ...loadWaiting(storage)].map((item) => [item.eventId, item]),
      );
      setFeed({
        path: feedPath,
        ...entries,
        known,
        answers: withPendingAnswers(entries.answers, [...pending.values()]),
      });
      setNow(Date.now());
    });
    refreshNow.current = () => {
      void send();
      void read();
    };
    refreshNow.current();
    const timer = window.setInterval(refreshNow.current, 60_000);
    return () => {
      refreshNow.current = undefined;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [feedPath, feedbackPath, storage]);

  const wake = nextDecisionWake(candidates, history, now);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules a browser timer for the next snooze, receipt or ranking boundary
  useEffect(() => {
    if (wake <= now || !Number.isFinite(wake)) return;
    const delay = Math.min(2_147_483_647, Math.max(1, wake - Date.now()));
    const timer = window.setTimeout(() => setNow(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [wake, now]);

  function checkAvailable(card: OpenDecisionCard) {
    if (inFlight.current.has(card.key)) throw new Error("This reply is already being sent.");
    const local = loadHistory(storage);
    const active = buildDecisionQueue(
      candidates,
      mergeDecisionHistory([...volatile, ...local], newestAnswers(local)),
      Date.now(),
    ).find((entry) => entry.status === "open" && entry.key === card.key);
    if (
      active?.status !== "open" ||
      decisionKey(active.candidate) !== decisionKey(card.candidate) ||
      active.candidate.updatedAt !== card.candidate.updatedAt
    ) {
      throw new Error(unavailable);
    }
    return active;
  }

  function retry() {
    refreshNow.current?.();
  }

  function discard() {
    discardFeedback(storage ?? window.localStorage, unsent.refused);
    setUnsent({ ...unsent, refused: [] });
    retry();
  }

  function tellFeed(given: DecisionFeed["answers"], items: readonly DecisionFeedback[]) {
    setFeed((current) => current && { ...current, answers: [...current.answers, ...given] });
    if (feedbackPath) void keepFeedback(storage, feedbackPath, items);
    retry();
  }

  /** Keeps an answer on this device and sends it to the feed. */
  function record(card: AnsweredCard, action: DispositionAction, eventId: string) {
    const item: DecisionDisposition = {
      eventId,
      cardId: card.key,
      scope: card.scope,
      kind: card.candidate.kind,
      identities: card.identities,
      at: Date.now(),
      ...action,
    };
    try {
      persistDecisionDisposition(storage ?? window.localStorage, item);
    } catch {
      if (item.type !== "sent") throw new Error("Couldn’t save the decision on this device.");
      setVolatile((previous) => [item, ...previous]);
      setNow(item.at);
    }
    tellFeed([item], [decisionFeedback(item)]);
  }

  /** Dismisses any card, such as a request the feed doesn't list. */
  function dismiss(card: AnsweredCard, reason: DismissReason, note = "") {
    const trimmed = note.trim().slice(0, 1_024);
    record(
      card,
      { type: "dismissed", reason, ...(trimmed ? { note: trimmed } : {}) },
      randomUUID(),
    );
  }

  /** Takes back the dismissal, snooze or handling of these cards, here and in the feed. */
  function restore(cardIds: ReadonlySet<string>) {
    const local = loadHistory(storage);
    const items = new Map<string, DecisionDisposition>();
    for (const item of mergeDecisionHistory(local, newestAnswers(local))) {
      if (item.type !== "sent" && cardIds.has(item.cardId)) items.set(item.cardId, item);
    }
    const restored = [...items.values()].map((item) =>
      restoredFeedback(item, Date.now(), randomUUID()),
    );
    restoreHiddenDecisions(storage ?? window.localStorage, cardIds);
    tellFeed(restored, restored);
  }

  function showHidden() {
    const hiding = history.filter(
      (item) =>
        item.type !== "sent" && hidden.some((card) => overlaps(card.identities, item.identities)),
    );
    restore(new Set(hiding.map((item) => item.cardId)));
  }

  const actions: DecisionQueueActions = {
    canSend: sendHandoff !== undefined,
    unsavedReceipts: new Set(volatile.map((item) => item.eventId)),
    dismiss(card, reason, note) {
      dismiss(checkAvailable(card), reason, note);
    },
    snooze(card, until) {
      if (!Number.isSafeInteger(until) || until <= Date.now()) {
        throw new Error("Choose a snooze time in the future.");
      }
      record(checkAvailable(card), { type: "snoozed", until }, randomUUID());
    },
    markHandled(card) {
      record(checkAvailable(card), { type: "handled" }, randomUUID());
    },
    async send(card, reply, seen) {
      const confirmed = checkAvailable(card);
      if (!sendHandoff || confirmed.candidate.owner !== "agent") throw new Error(unavailable);
      const text = reply.trim();
      if (!text || text.length > 8_192) throw new Error("Enter a reply of 1 to 8,192 characters.");
      await withSendLock(sendLockName(card.key), async () => {
        // Another window may have sent one while this one waited.
        const current = checkAvailable(card);
        const { key, scope, title } = current;
        const revision = decisionRevision(current);
        const pending = claimSend(key, { text, scope, revision }, seen);
        await whileSending(inFlight.current, key, async () => {
          const clientRequestId = feedPath
            ? await reserveReply(
                feedPath,
                await feedOrigin(),
                decisionKey(current.candidate),
                current.candidate.updatedAt,
                pending,
              )
            : pending.clientRequestId;
          const reserved = { ...pending, clientRequestId };
          if (clientRequestId !== pending.clientRequestId) writePendingSend(key, reserved);
          const handoff = { scope, cardId: key, clientRequestId, text };
          const result = await sendHandoff(handoff).catch((failure: unknown) => {
            if (isRefused(failure)) writePendingSend(key, { ...reserved, refused: true });
            throw failure;
          });
          if (!result.messageId?.trim() || result.messageId.length > 256) {
            throw new Error("T3 did not return a message receipt.");
          }
          record(current, { type: "sent", messageId: result.messageId, title }, clientRequestId);
          // Without its receipt, a reload would offer the card again, and only this ID stops a repeat.
          if (loadHistory(storage).some((item) => item.eventId === clientRequestId)) {
            writePendingSend(key, null);
          }
        });
      });
    },
  };
  return {
    /** False until the feed has been read once. */
    loaded: feed?.path === feedPath,
    cards,
    history,
    actions,
    hiddenCount: hidden.length,
    showHidden,
    dismiss,
    restore,
    trouble: { outOfDate, ...unsent, retry, discard },
  };
}
