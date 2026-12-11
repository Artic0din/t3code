import { msg } from "gt-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { m } from "../../i18n/messages";
import { randomUUID } from "../../lib/utils";

import { loadDecisionFeed, postDecisionFeedback } from "./feed";
import {
  persistDecisionDisposition,
  readDecisionHistory,
  restoreHiddenDecisions,
  subscribeToDecisionHistory,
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
const noHistory: readonly DecisionDisposition[] = [];
const unavailable = msg("This decision has changed or is no longer open.");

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
    readonly candidates: readonly DecisionCandidate[];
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
  const history = volatile.length ? [...volatile, ...stored] : stored;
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
      void loadDecisionFeed(path, window.location.origin, controller.signal).then((entries) => {
        // A failed poll keeps the open cards, and any reply being typed in them.
        if (controller.signal.aborted || entries === null) return;
        setFeed({ path, candidates: entries });
        setNow(Date.now());
      });
    }
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    return () => {
      active?.abort();
      window.clearInterval(timer);
    };
  }, [feedPath]);

  const wake = nextDecisionWake(candidates, history, now);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules a browser timer for the next snooze, receipt or ranking boundary
  useEffect(() => {
    if (wake <= now || !Number.isFinite(wake)) return;
    const delay = Math.min(2_147_483_647, Math.max(1, wake - Date.now()));
    const timer = window.setTimeout(() => setNow(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [wake, now]);

  function checkAvailable(card: OpenDecisionCard) {
    if (inFlight.current.has(card.key))
      throw new Error(m(msg("This reply is already being sent.")));
    const active = buildDecisionQueue(
      candidates,
      [...volatile, ...loadHistory(storage)],
      Date.now(),
    ).find((entry) => entry.status === "open" && entry.key === card.key);
    if (
      active?.status !== "open" ||
      decisionKey(active.candidate) !== decisionKey(card.candidate) ||
      active.candidate.updatedAt !== card.candidate.updatedAt
    ) {
      throw new Error(m(unavailable));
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
      const target = storage ?? window.localStorage;
      persistDecisionDisposition(target, item);
    } catch {
      if (item.type !== "sent")
        throw new Error(m(msg("Couldn’t save the decision on this device.")));
      setVolatile((previous) => [item, ...previous]);
      setNow(item.at);
      return;
    }
    if (feedbackPath) void postDecisionFeedback(feedbackPath, window.location.origin, item);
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
        throw new Error(m(msg("Choose a snooze time in the future.")));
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
        throw new Error(m(unavailable));
      }
      const text = request.text.trim();
      if (!text || text.length > 8_192)
        throw new Error(m(msg("Enter a reply of 1 to 8,192 characters.")));
      const deliver = async () => {
        const current = checkAvailable(card);
        await whileSending(inFlight.current, card.key, async () => {
          const result = await sendHandoff({ ...request, text });
          if (!result.messageId?.trim() || result.messageId.length > 256) {
            throw new Error(m(msg("T3 did not return a message receipt.")));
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
    showHidden: () => restoreHiddenDecisions(storage ?? window.localStorage),
  };
}
