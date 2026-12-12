import { useAtomValue } from "@effect/atom-react";
import { everyChatListKnownAtom } from "./everyChatListKnown";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { RuntimeRequestId, type ScopedThreadRef } from "@t3tools/contracts";

import { requestIdOf, requestKey, type Space, type Workspace } from "./model";
import { inRequestOrder, useHandledRequests } from "./requestOutcomes";
import { useWorkspaceDecisions } from "./WorkspaceDecisions";

/** A request in the sidebar's list, which stays there while the agent acts on the answer. */
export type NeedsMeRequest = Pick<
  Space["waiting"][number],
  "ref" | "thread" | "project" | "kind" | "since" | "requestId"
> & { readonly handedOff: boolean };

/** What waits on the user, for Home and the sidebar to list and count alike. */
export function useNeedsMe({ spaces, waiting, threads }: Workspace) {
  const { decisions, complete } = useWorkspaceDecisions(spaces);
  const everyListKnown = useAtomValue(everyChatListKnownAtom);
  const openDecisions = decisions.filter((row) => row.card.status === "open");
  const requests = useHandledRequests(
    waiting,
    openDecisions.map((row) => row.card.key),
  );

  /** The chat, if it is still on the work it had when the answer reached it. */
  function working(ref: ScopedThreadRef, answeredAt: number) {
    const key = threadKey(ref);
    const row = threads.find((candidate) => threadKey(candidate.ref) === key);
    if (!row || !isThreadWorking(row.thread)) return undefined;
    return Date.parse(row.thread.latestRun?.requestedAt ?? "") > answeredAt ? undefined : row;
  }

  // A chat answered more than once is listed for the last answer.
  const waitingKeys = new Set(requests.waiting.map(requestKey));
  const handedOff = new Map<string, NeedsMeRequest>();
  for (const outcome of requests.handled.toSorted((left, right) => left.at - right.at)) {
    const { key, ref, kind, since, at } = outcome;
    if (outcome.status !== "sent" || (kind !== "approval" && kind !== "question")) continue;
    const row = waiting.find((request) => requestKey(request) === key) ?? working(ref, at);
    if (!row) continue;
    const requestId = RuntimeRequestId.make(requestIdOf(key));
    handedOff.set(threadKey(ref), { ...row, kind, since, requestId, handedOff: true });
  }
  return {
    decisions,
    complete: complete && everyListKnown,
    attention: new Set([
      ...openDecisions.map((row) => row.space),
      ...spaces.filter((space) =>
        space.waiting.some((request) => waitingKeys.has(requestKey(request))),
      ),
    ]),
    requests,
    count: requests.waiting.length + openDecisions.length,
    /** The sidebar's list, which also keeps what the agent is acting on. */
    listed: {
      requests: inRequestOrder([
        ...requests.waiting.map((request) => ({ ...request, handedOff: false })),
        ...handedOff.values(),
      ]),
      decisions: decisions.filter(
        ({ card, thread }) =>
          card.status === "open" ||
          working({ environmentId: thread.environmentId, threadId: thread.id }, card.receipt.at) !==
            undefined,
      ),
    },
  };
}
