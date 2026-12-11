/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { useEffect, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { RelativeTime } from "~/components/RelativeTime";
import { environmentCatalog } from "~/connection/catalog";
import { environmentPresentations } from "~/state/presentation";
import { environmentThreadStateAtom, threadEnvironment } from "~/state/threads";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useAtomCommand } from "~/state/use-atom-command";

import type { WorkspaceThread } from "../model";
import type { SpaceResourceData } from "./model";

const waitingOnYou = "Waiting on you";
const leadStatuses: Partial<Record<ThreadListStatus, string>> = {
  approval: waitingOnYou,
  input: waitingOnYou,
  request: waitingOnYou,
  preparing: "Working",
  working: "Working",
  waiting: "Working",
  failed: "Failed",
  limited: "Failed",
};

function SpaceCatchUp({
  title,
  catchUp,
  needsMe,
  leadStatus,
  link,
  status,
  retry,
}: {
  readonly title: string;
  readonly catchUp: SpaceResourceData["catchUp"];
  readonly needsMe: boolean;
  readonly leadStatus: string | undefined;
  readonly link: ReactNode;
  readonly status: string;
  readonly retry: (() => void) | undefined;
}) {
  return (
    <section data-space-catch-up="">
      <header>
        <h2>{`Catch-up from ${title}`}</h2>
        {catchUp ? (
          <time dateTime={catchUp.updatedAt}>
            <RelativeTime timestamp={catchUp.updatedAt} />
          </time>
        ) : null}
        <span>
          {leadStatus ? <small>{leadStatus}</small> : null}
          {needsMe && leadStatus !== waitingOnYou ? <small>Needs you</small> : null}
          {link}
        </span>
      </header>
      {catchUp ? <p>{catchUp.text}</p> : <p role="status">{status}</p>}
      {retry ? (
        <Button size="sm" variant="ghost" onClick={retry}>
          Retry catch-up
        </Button>
      ) : null}
    </section>
  );
}

export function LeadCatchUp({
  lead,
  catchUp,
  needsMe,
  link,
}: {
  readonly lead: WorkspaceThread;
  readonly catchUp: SpaceResourceData["catchUp"];
  readonly needsMe: boolean;
  readonly link: ReactNode;
}) {
  const { environmentId, threadId } = lead.ref;
  const detail = environmentThreadStateAtom(environmentId, threadId);
  const result = useAtomValue(detail);
  const refresh = useAtomRefresh(detail);
  const phase = useAtomValue(environmentPresentations.connectionPhaseAtom(environmentId));
  const state = AsyncResult.getOrElse(result, () => undefined);
  const projection = state && Option.getOrUndefined(state.data);
  // Runs outside this snapshot's window ended long ago. The ones in it can still be going.
  const unfinished = new Set(
    projection?.runs.flatMap(({ id, status }) => (status === "completed" ? [] : [id])),
  );
  const message = projection?.messages.findLast(
    (entry) =>
      entry.threadId === threadId &&
      entry.role === "assistant" &&
      !entry.streaming &&
      !entry.workflowScript &&
      entry.text.trim() !== "" &&
      (entry.runId === null || !unfinished.has(entry.runId)),
  );
  const failedHistory = Boolean(state?.history.error);
  const cursor = state?.status === "live" ? state.history.historyCursor : null;
  const loadEarlier = useStableCallback(
    useAtomCommand(threadEnvironment.loadEarlierHistory, { reportFailure: false }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read older pages only until the lead's most recent completed reply is found.
  useEffect(() => {
    if (message || cursor === null || failedHistory) return;
    const controller = new AbortController();
    void loadEarlier({ environmentId, input: { threadId } }, { signal: controller.signal });
    return () => controller.abort();
  }, [message, cursor, failedHistory, environmentId, threadId, loadEarlier]);

  const reply = message && {
    text: message.text
      .trim()
      .replace(/^(?:#{1,6}|>|[-*])\s+/gm, "")
      .replace(/\*\*|`/g, ""),
    updatedAt: DateTime.formatIso(message.updatedAt),
  };
  // The feed doesn't say which chat wrote its catch-up. One from before this chat was another lead's.
  const after = Math.max(
    Date.parse(lead.thread.createdAt),
    reply ? Date.parse(reply.updatedAt) : 0,
  );
  const newest = catchUp?.text.trim() && Date.parse(catchUp.updatedAt) > after ? catchUp : reply;
  const failed =
    result._tag === "Failure" ||
    state?.status === "deleted" ||
    (state !== undefined && Option.isSome(state.error));
  const offline =
    phase === "offline" || phase === "available" || phase === "error" || phase === "unsupported";
  const status = offline
    ? "Lead history is offline."
    : failed || failedHistory
      ? "Lead history is unavailable."
      : state?.status === "live" && cursor === null
        ? "The lead has not replied yet."
        : "Loading lead history…";
  const reconnect = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  const retry = offline
    ? () => void reconnect(environmentId)
    : newest
      ? undefined
      : failedHistory
        ? () => void loadEarlier({ environmentId, input: { threadId } })
        : failed
          ? refresh
          : undefined;
  return (
    <SpaceCatchUp
      title={lead.thread.title}
      catchUp={newest}
      needsMe={needsMe}
      leadStatus={offline ? "Offline" : leadStatuses[resolveThreadListStatus(lead.thread)]}
      link={link}
      status={status}
      retry={retry}
    />
  );
}
