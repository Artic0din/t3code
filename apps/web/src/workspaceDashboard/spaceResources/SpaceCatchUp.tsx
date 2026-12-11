/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { useAtomValue } from "@effect/atom-react";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { useEffect, type ReactNode } from "react";

import { RelativeTime } from "~/components/RelativeTime";
import { environmentThreadStateAtom, threadEnvironment } from "~/state/threads";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useAtomCommand } from "~/state/use-atom-command";

import type { WorkspaceThread } from "../model";
import { latestMessage } from "../WorkspaceThreadRows";
import type { SpaceResourceData } from "./model";

function SpaceCatchUp({
  title,
  catchUp,
  needsMe,
  link,
}: {
  readonly title: string;
  readonly catchUp: SpaceResourceData["catchUp"];
  readonly needsMe: boolean;
  readonly link: ReactNode;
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
      {catchUp ? <p>{catchUp.text}</p> : null}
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
  const message = useAtomValue(detail, (result) => {
    const state = AsyncResult.getOrElse(result, () => undefined);
    const projection = state && Option.getOrUndefined(state.data);
    return projection?.messages.findLast(
      (entry) =>
        entry.threadId === threadId &&
        entry.role === "assistant" &&
        !entry.workflowScript &&
        entry.text.trim() !== "",
    );
  });
  const cursor = useAtomValue(detail, (result) => {
    const state = AsyncResult.getOrElse(result, () => undefined);
    return state?.status === "live" && !state.history.error ? state.history.historyCursor : null;
  });
  const loadEarlier = useStableCallback(
    useAtomCommand(threadEnvironment.loadEarlierHistory, { reportFailure: false }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read older pages only when the lead's bounded snapshot has no reply.
  useEffect(() => {
    if (message || cursor === null) return;
    const controller = new AbortController();
    void loadEarlier({ environmentId, input: { threadId } }, { signal: controller.signal });
    return () => controller.abort();
  }, [message, cursor, environmentId, threadId, loadEarlier]);

  const reply = message && {
    text:
      message.text
        .trim()
        .split("\n", 1)[0]!
        .replace(/^(?:#{1,6}|>|[-*])\s+/, "")
        .replace(/\*\*|`/g, "") || message.text.trim(),
    updatedAt: DateTime.formatIso(message.updatedAt),
  };
  const summary = latestMessage(lead);
  const local = reply ?? (summary?.role === "assistant" ? summary : undefined);
  const feedDate = catchUp?.text.trim() ? Date.parse(catchUp.updatedAt) : Number.NaN;
  const newest = Number.isNaN(feedDate)
    ? local
    : local && Date.parse(local.updatedAt) >= feedDate
      ? local
      : catchUp;
  return <SpaceCatchUp title={lead.thread.title} catchUp={newest} needsMe={needsMe} link={link} />;
}
