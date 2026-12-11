/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { useEffect, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { RelativeTime } from "~/components/RelativeTime";
import { environmentPresentations } from "~/state/presentation";
import { environmentThreadStateAtom, threadEnvironment } from "~/state/threads";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useAtomCommand } from "~/state/use-atom-command";

import type { WorkspaceThread } from "../model";
import type { SpaceResourceData } from "./model";

function SpaceCatchUp({
  title,
  catchUp,
  needsMe,
  link,
  status,
  retry,
}: {
  readonly title: string;
  readonly catchUp: SpaceResourceData["catchUp"];
  readonly needsMe: boolean;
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
          {needsMe ? <small>Needs me</small> : null}
          {link}
        </span>
      </header>
      {catchUp ? <p>{catchUp.text}</p> : <p role="status">{status}</p>}
      {!catchUp && retry ? (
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
  const message = projection?.messages.findLast(
    (entry) =>
      entry.threadId === threadId &&
      entry.role === "assistant" &&
      !entry.streaming &&
      !entry.workflowScript &&
      entry.text.trim() !== "",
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
  const newest =
    catchUp?.text.trim() && (!reply || Date.parse(catchUp.updatedAt) > Date.parse(reply.updatedAt))
      ? catchUp
      : reply;
  const failed = result._tag === "Failure" || (state !== undefined && Option.isSome(state.error));
  const offline =
    state?.status === "cached" ||
    !navigator.onLine ||
    (state?.status !== "live" &&
      (phase === "offline" || phase === "available" || phase === "unsupported"));
  const loading = result.waiting || state?.status === "synchronizing" || cursor !== null;
  const status =
    failed || failedHistory
      ? "Lead history is unavailable."
      : offline
        ? "Lead history is offline."
        : loading
          ? "Loading lead history…"
          : "The lead has not replied yet.";
  const retry = failedHistory
    ? () => void loadEarlier({ environmentId, input: { threadId } })
    : failed || offline
      ? refresh
      : undefined;
  return (
    <SpaceCatchUp
      title={lead.thread.title}
      catchUp={newest}
      needsMe={needsMe}
      link={link}
      status={status}
      retry={retry}
    />
  );
}
