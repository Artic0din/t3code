import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  filterVisibleThreadListThreads,
  type FilterVisibleThreadListOptions,
  type VisibleThreadListThread,
} from "@t3tools/client-runtime/state/thread-list";

export function hidePendingSidebarRemovals<T extends VisibleThreadListThread>(
  threads: readonly T[],
  scope: FilterVisibleThreadListOptions,
  pendingRemovalKeys: ReadonlySet<string>,
): readonly T[] {
  if (pendingRemovalKeys.size === 0) return threads;
  // Compute the original hierarchy before hiding its parent or handoff destination.
  return filterVisibleThreadListThreads(threads, scope).filter(
    (thread) =>
      !pendingRemovalKeys.has(
        threadKey({ environmentId: thread.environmentId, threadId: thread.id }),
      ),
  );
}
