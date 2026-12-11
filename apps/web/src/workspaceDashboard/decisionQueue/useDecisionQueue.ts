import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { randomUUID } from "../../lib/utils";

import { feedOrigin } from "../feedOrigin";
import {
  decisionFeedback,
  loadDecisionFeed,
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
  type UnsentFeedback,
} from "./history";
import {
  buildDecisionQueue,
  decisionKey,
  nextDecisionWake,
  type DecisionCandidate,
  type DecisionDisposition,
  type DecisionHandoff,
  type DismissReason,
  type OpenDecisionCard,
  type SendDecisionHandoff,
} from "./model";

const noCandidates: readonly DecisionCandidate[] = [];
const noAnswers: DecisionFeed["answers"] = [];
const nothingUnsent: UnsentFeedback = { unsaved: 0, refused: [] };
const noHistory: readonly DecisionDisposition[] = [];
const unavailable = "This decision has changed or is no longer open.";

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
  readonly send: (card: OpenDecisionCard, request: DecisionHandoff) => Promise<void>;
}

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
  origin: string,
  signal: AbortSignal,
) {
  if (!path) return nothingUnsent;
  try {
    return await flushDecisionFeedback(storage ?? window.localStorage, path, origin, signal);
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
    const { signal } = new AbortController();
    for (const item of items) await postDecisionFeedback(path, origin, item, signal);
  }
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
  const [trouble, setTrouble] = useState({ outOfDate: false, ...nothingUnsent });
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
    return [...feed.answers, ...local.filter((item) => !feed.known.has(item.eventId))];
  }
  const history = mergeDecisionHistory([...volatile, ...stored], newestAnswers(stored));
  const cards = buildDecisionQueue(candidates, history, now);
  const everyCard = buildDecisionQueue(
    candidates,
    history.filter((item) => item.type === "sent"),
    now,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the configured HTTP feed while mounted and after each answer, and aborts on path changes or unmount
  useEffect(() => {
    if (!feedPath && !feedbackPath) return;
    let active: AbortController | undefined;
    async function refresh() {
      active?.abort();
      active = new AbortController();
      const { signal } = active;
      const origin = await feedOrigin();
      const known = new Set(loadHistory(storage).map((item) => item.eventId));
      // Send first, so the poll can't undo what this device just did.
      const unsent = await sendWaiting(storage, feedbackPath, origin, signal);
      const entries = feedPath ? await loadDecisionFeed(feedPath, origin, signal) : null;
      if (signal.aborted) return;
      setTrouble({ outOfDate: Boolean(feedPath) && entries === null, ...unsent });
      // A failed poll keeps the open cards, and any reply being typed in them.
      if (!feedPath || entries === null) return;
      setFeed({
        path: feedPath,
        ...entries,
        known,
        answers: [
          ...entries.answers,
          ...loadWaiting(storage).filter((item) => !unsent.refused.includes(item.eventId)),
        ],
      });
      setNow(Date.now());
    }
    refreshNow.current = () => void refresh();
    refreshNow.current();
    const timer = window.setInterval(refreshNow.current, 60_000);
    return () => {
      refreshNow.current = undefined;
      active?.abort();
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
    discardFeedback(storage ?? window.localStorage, trouble.refused);
    setTrouble({ ...trouble, refused: [] });
    retry();
  }

  function tellFeed(given: DecisionFeed["answers"], items: readonly DecisionFeedback[]) {
    setFeed((current) => current && { ...current, answers: [...current.answers, ...given] });
    if (feedbackPath) void keepFeedback(storage, feedbackPath, items);
    retry();
  }

  function record(card: OpenDecisionCard, action: DispositionAction, eventId: string) {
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

  function showHidden() {
    const hidden = new Map(
      history.filter((item) => item.type !== "sent").map((item) => [item.cardId, item]),
    );
    const restored = [...hidden.values()].map((item) =>
      restoredFeedback(item, Date.now(), randomUUID()),
    );
    restoreHiddenDecisions(storage ?? window.localStorage);
    tellFeed(restored, restored);
  }

  const actions: DecisionQueueActions = {
    canSend: sendHandoff !== undefined,
    unsavedReceipts: new Set(volatile.map((item) => item.eventId)),
    dismiss(card, reason, note) {
      const trimmed = note?.trim().slice(0, 1_024);
      record(
        checkAvailable(card),
        { type: "dismissed", reason, ...(trimmed ? { note: trimmed } : {}) },
        randomUUID(),
      );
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
    async send(card, request) {
      const confirmed = checkAvailable(card);
      if (
        !sendHandoff ||
        confirmed.candidate.owner !== "agent" ||
        request.cardId !== confirmed.key ||
        request.scope.environmentId !== confirmed.scope.environmentId ||
        request.scope.projectId !== confirmed.scope.projectId ||
        request.scope.threadId !== confirmed.scope.threadId
      ) {
        throw new Error(unavailable);
      }
      const text = request.text.trim();
      if (!text || text.length > 8_192) throw new Error("Enter a reply of 1 to 8,192 characters.");
      const deliver = async () => {
        const current = checkAvailable(card);
        await whileSending(inFlight.current, card.key, async () => {
          const result = await sendHandoff({ ...request, text });
          if (!result.messageId?.trim() || result.messageId.length > 256) {
            throw new Error("T3 did not return a message receipt.");
          }
          record(
            current,
            { type: "sent", messageId: result.messageId, title: current.title },
            request.clientRequestId,
          );
        });
      };
      if (window.navigator.locks) {
        await window.navigator.locks.request("t3.workspace.decision.send." + card.key, deliver);
      } else {
        await deliver();
      }
    },
  };
  return {
    cards,
    history,
    actions,
    hiddenCount: everyCard.length - cards.length,
    showHidden,
    trouble: { ...trouble, retry, discard },
  };
}
