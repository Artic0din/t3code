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
  flushDecisionFeedback,
  mergeDecisionHistory,
  persistDecisionDisposition,
  queueDecisionFeedback,
  readDecisionHistory,
  restoreHiddenDecisions,
  subscribeToDecisionHistory,
  waitingAnswers,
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

async function sendFeedback(
  storage: Storage | undefined,
  path: string | undefined,
  items: readonly DecisionFeedback[] = [],
) {
  if (!path) return;
  try {
    const target = storage ?? window.localStorage;
    for (const item of items) queueDecisionFeedback(target, item);
    await flushDecisionFeedback(target, path, await feedOrigin());
  } catch (error) {
    const origin = await feedOrigin();
    // This device can't keep the answers, so this is their only chance to be sent.
    console.error("Couldn’t keep answers for the decision feed", error);
    for (const item of items) await postDecisionFeedback(path, origin, item);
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
  }>();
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
  const answers = feed && feed.path === feedPath ? feed.answers : noAnswers;
  const history = mergeDecisionHistory([...volatile, ...stored], answers);
  const cards = buildDecisionQueue(candidates, history, now);
  const everyCard = buildDecisionQueue(
    candidates,
    history.filter((item) => item.type === "sent"),
    now,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the configured HTTP feed while mounted and aborts on path changes or unmount
  useEffect(() => {
    if (!feedPath) return;
    let active: AbortController | undefined;
    function refresh() {
      const path = feedPath;
      if (!path) return;
      active?.abort();
      const controller = new AbortController();
      active = controller;
      void (async () => {
        // Send first, so the poll can't undo what this device just did.
        await sendFeedback(storage, feedbackPath);
        const entries = await loadDecisionFeed(path, await feedOrigin(), controller.signal);
        // A failed poll keeps the open cards, and any reply being typed in them.
        if (controller.signal.aborted || entries === null) return;
        setFeed({ path, ...entries, answers: [...entries.answers, ...loadWaiting(storage)] });
        setNow(Date.now());
      })();
    }
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    return () => {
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
    const active = buildDecisionQueue(
      candidates,
      mergeDecisionHistory([...volatile, ...loadHistory(storage)], answers),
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
    void sendFeedback(storage, feedbackPath, [decisionFeedback(item)]);
  }

  function showHidden() {
    const hidden = new Map(
      history.filter((item) => item.type !== "sent").map((item) => [item.cardId, item]),
    );
    restoreHiddenDecisions(storage ?? window.localStorage);
    setFeed(
      (current) =>
        current && { ...current, answers: current.answers.filter((item) => item.type === "sent") },
    );
    void sendFeedback(
      storage,
      feedbackPath,
      [...hidden.values()].map((item) => restoredFeedback(item, Date.now(), randomUUID())),
    );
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
  };
}
