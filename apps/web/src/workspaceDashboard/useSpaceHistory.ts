import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useContext } from "react";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import { parseProjectKey, projectKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentShell } from "../state/shell";
import { olderSettledThreads } from "../state/threads";
import type { Space } from "./model";

// The native reader stops at the end of the shelf, including short pages and read failures.
const allPages = Number.MAX_SAFE_INTEGER;

function projectScopes(keys: readonly string[]) {
  const grouped = new Map<EnvironmentId, ProjectId[]>();
  for (const key of keys) {
    const { environmentId, projectId } = parseProjectKey(key);
    const ids = grouped.get(environmentId);
    if (ids) ids.push(projectId);
    else grouped.set(environmentId, [projectId]);
  }
  return [...grouped].map(([environmentId, projectIds]) => ({
    environmentId,
    projectIds,
  }));
}

const historyAtom = Atom.family((key: string) => {
  const [keys, enabled] = JSON.parse(key) as readonly [readonly string[], boolean];
  const scopes = projectScopes(keys);
  return Atom.make((get) =>
    scopes.map((scope) => {
      const { environmentId, projectIds } = scope;
      const state = AsyncResult.getOrElse(
        get(environmentShell.stateAtom(environmentId)),
        () => null,
      );
      const snapshot = state && Option.getOrNull(state.snapshot);
      const cut = snapshot?.olderSettled;
      const older = enabled ? get(olderSettledThreads.olderSettledAtom(environmentId)) : null;
      const hasOlder = older
        ? projectIds.some((projectId) => (older.counts.get(projectId) ?? 0) > 0)
        : cut?.counts.some(({ projectId, count }) => count > 0 && projectIds.includes(projectId));
      const pages =
        enabled && hasOlder ? get(olderSettledThreads.pagesAtom(scope, allPages)) : undefined;
      const known = new Set<ThreadId>();
      for (const thread of snapshot?.threads ?? []) {
        if (projectIds.includes(thread.projectId)) known.add(thread.id);
      }
      const baseIds = new Set(snapshot?.threads.map(({ id }) => id));
      const threads = (pages?.reads ?? []).flatMap((page) => {
        if (page.snapshotSequence < (cut?.asOfSequence ?? 0)) return [];
        return page.threads.flatMap((thread) => {
          if (
            baseIds.has(thread.id) ||
            (state?.removedAt.get(thread.id) ?? -1) > page.snapshotSequence
          )
            return [];
          known.add(thread.id);
          baseIds.add(thread.id);
          return presentThreadShell(environmentId, thread);
        });
      });
      return {
        scope,
        known,
        removed: state?.removedAt,
        threads,
        loading: pages?.status === "pending",
        unavailable: pages?.status === "failed",
        hasUnloaded: hasOlder === true && (pages?.status !== "ready" || pages.frontier !== null),
        complete:
          state?.status === "live" &&
          (!hasOlder || (pages?.status === "ready" && pages.frontier === null)),
      };
    }),
  );
});

export function useSpaceHistory(space: Space | undefined, enabled: boolean) {
  const keys = (space?.copies ?? [])
    .map((copy) =>
      projectKey({
        environmentId: copy.environmentId,
        projectId: copy.id,
      }),
    )
    .sort();
  const history = useAtomValue(historyAtom(JSON.stringify([keys, enabled])));
  const registry = useContext(RegistryContext);
  return {
    history,
    retry: () => {
      for (const { scope, unavailable } of history) {
        if (unavailable) olderSettledThreads.retryPages(registry, scope, allPages);
      }
    },
  };
}
