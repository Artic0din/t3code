import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  partitionThreadList,
  resolveOlderSettledScopes,
  THREAD_LIST_SETTLED_PAGE_COUNT,
} from "@t3tools/client-runtime/state/thread-list";
import { useState } from "react";

import { useSnoozeWakeClock } from "../components/Sidebar.logic";
import { useDelegatedUnderParent, useQuietThreadShells, useServerConfigs } from "../state/entities";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../state/olderSettledShelf";
import type { Space } from "./model";
import { pendingSidebarRemovalKeysAtom } from "./pendingSidebarRemovals";
import { hidePendingSidebarRemovals } from "./sidebarThreadVisibility";

const keyOf = (thread: EnvironmentThreadShell) =>
  threadKey(scopeThreadRef(thread.environmentId, thread.id));

/** The chats the sidebar lists nowhere else, pinned ones first, then the latest. */
export function useRecents(
  spaces: readonly Space[],
  waiting: readonly Pick<Space["waiting"][number], "ref">[],
  openKey: string | null,
) {
  const shells = useQuietThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const pendingRemovals = useAtomValue(pendingSidebarRemovalKeysAtom);
  const environmentIds = [...useServerConfigs().keys()];
  const now = new Date(useSnoozeWakeClock(shells)).toISOString();
  const [olderShown, setOlderShown] = useState(0);

  const partition = partitionThreadList({
    threads: hidePendingSidebarRemovals(shells, { delegatedUnderParent }, pendingRemovals),
    now,
    delegatedUnderParent,
    sortActiveBySend: true,
  });
  const shelf = useOlderSettledShelf({
    scopes: resolveOlderSettledScopes({ environmentIds }),
    expanded: olderShown > 0,
    visibleCount: olderShown,
  });
  const settled = partition.settledThreads.filter(shelf.isListed);
  useOlderSettledShelfGrowth(shelf, settled);

  const elsewhere = new Set(
    [
      ...waiting,
      ...spaces.flatMap((space) => [...(space.lead ? [space.lead] : []), ...space.retiredLeads]),
    ].map((row) => threadKey(row.ref)),
  );
  const isListed = (thread: EnvironmentThreadShell) => !elsewhere.has(keyOf(thread));
  const older = [...partition.snoozedThreads, ...settled].filter(isListed);
  const hasFailed = shelf.failed && older.length <= olderShown;
  const open = older.slice(olderShown).filter((thread) => keyOf(thread) === openKey);
  return {
    threads: [
      ...[...partition.pinnedThreads, ...partition.activeThreads].filter(isListed),
      ...older.slice(0, olderShown),
      ...open,
    ],
    hasMore: older.length > olderShown || shelf.unloadedCount(partition.visibleThreads) > 0,
    isLoading: shelf.loading,
    hasFailed,
    showMore: () => {
      if (shelf.loading) return;
      shelf.retry();
      // A failed page was already counted when it was first asked for.
      if (!hasFailed) setOlderShown(olderShown + THREAD_LIST_SETTLED_PAGE_COUNT);
    },
    showLess: olderShown > 0 ? () => setOlderShown(0) : null,
  };
}
