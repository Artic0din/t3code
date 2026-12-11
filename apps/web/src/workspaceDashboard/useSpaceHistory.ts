import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { threadFamilyRead, type ThreadFamilyRead } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useContext, useEffect } from "react";

import { environmentPresentations } from "../state/presentation";
import { environmentShell } from "../state/shell";
import { olderSettledThreads, threadFamilies } from "../state/threads";
import type { Space } from "./model";

type Scope = { readonly environmentId: EnvironmentId; readonly projectIds: readonly ProjectId[] };

// The native reader stops at the end of the shelf, including short pages and read failures.
const allPages = Number.MAX_SAFE_INTEGER;

const machinesAtom = Atom.family((key: string) => {
  const [scopes, leads, showOlder] = JSON.parse(key) as [Scope[], string[], boolean];
  return Atom.make((get) =>
    scopes.map((scope) => {
      const { environmentId, projectIds } = scope;
      const reads = leads
        .map(parseThreadKey)
        .filter((lead) => lead.environmentId === environmentId)
        .map(({ threadId }): ThreadFamilyRead =>
          threadFamilyRead(get(threadFamilies.familyAtom(environmentId, threadId))),
        );
      const older = get(olderSettledThreads.olderSettledAtom(environmentId));
      const hasOlder = projectIds.some((id) => (older?.counts.get(id) ?? 0) > 0);
      if (hasOlder) {
        const shell = AsyncResult.getOrElse(
          get(environmentShell.stateAtom(environmentId)),
          () => null,
        );
        // Until this session's first snapshot, T3 reports its pages as ready with no more to read.
        const pages =
          showOlder && shell?.generation
            ? get(olderSettledThreads.pagesAtom(scope, allPages)).status
            : "pending";
        reads.push(pages === "ready" ? "settled" : pages);
      }
      const phase = get(environmentPresentations.connectionPhaseAtom(environmentId));
      const reachable = phase === "connected" || phase === "connecting" || phase === "reconnecting";
      const status = reads.every((read) => read === "settled")
        ? "ready"
        : !reachable
          ? "offline"
          : reads.includes("pending")
            ? "loading"
            : "unavailable";
      return { scope, hasOlder, status } as const;
    }),
  );
});

/**
 * Loads the chats T3's thread list leaves out: the idle subagents of a Space's leads and, when
 * `showOlder` is set, its older settled chats. They arrive through the list like any other chat.
 */
export function useSpaceHistory(space: Space | undefined, showOlder: boolean) {
  const registry = useContext(RegistryContext);
  const copies = space?.copies ?? [];
  const scopes = [...new Set(copies.map((copy) => copy.environmentId))].map(
    (environmentId): Scope => ({
      environmentId,
      projectIds: copies.flatMap((copy) => (copy.environmentId === environmentId ? copy.id : [])),
    }),
  );
  const leads = [...(space?.lead ? [space.lead] : []), ...(space?.retiredLeads ?? [])]
    .map(({ ref }) => threadKey(ref))
    .sort();
  const machines = useAtomValue(machinesAtom(JSON.stringify([scopes, leads, showOlder])));

  const leadsKey = JSON.stringify(leads);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts the leads' families into T3's thread list while the Space is open
  useEffect(() => {
    const releases = (JSON.parse(leadsKey) as string[])
      .map(parseThreadKey)
      .map(({ environmentId, threadId }) =>
        threadFamilies.mount(registry, environmentId, threadId),
      );
    return () => {
      for (const release of releases) release();
    };
  }, [registry, leadsKey]);

  const olderKey = JSON.stringify(
    machines.flatMap(({ hasOlder, scope }) => (showOlder && hasOlder ? [scope] : [])),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts older settled chats into T3's thread list while they are shown
  useEffect(() => {
    const releases = (JSON.parse(olderKey) as Scope[]).map((scope) =>
      threadFamilies.mountRows(
        registry,
        scope.environmentId,
        olderSettledThreads.rowsKey(scope, allPages),
        olderSettledThreads.pageRowsAtom(scope, allPages),
      ),
    );
    return () => {
      for (const release of releases) release();
    };
  }, [registry, olderKey]);

  const machinesThatAre = (status: (typeof machines)[number]["status"]) =>
    machines.flatMap((machine) => (machine.status === status ? [machine.scope.environmentId] : []));
  return {
    ready: machines.every(({ status }) => status === "ready"),
    loading: machines.some(({ status }) => status === "loading"),
    offline: machinesThatAre("offline"),
    unavailable: machinesThatAre("unavailable"),
    retry: () => {
      for (const { scope, status } of machines) {
        if (status === "unavailable") olderSettledThreads.retryPages(registry, scope, allPages);
      }
      for (const { environmentId, threadId } of leads.map(parseThreadKey)) {
        threadFamilies.refresh(registry, environmentId, threadId);
      }
    },
  };
}
