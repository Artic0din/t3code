import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";

import type { Sorts } from "./spaceGroups";

export type ListFilter = { readonly text: string; readonly status: "all" | "needs" | "working" };
export const NO_FILTER: ListFilter = { text: "", status: "all" };

export const isFiltering = ({ text, status }: ListFilter) => !!text.trim() || status !== "all";
export const hasText = (filter: ListFilter, ...names: readonly string[]) =>
  names.some((name) => name.toLowerCase().includes(filter.text.trim().toLowerCase()));
export const byName = (left: string, right: string) =>
  left.localeCompare(right, undefined, { sensitivity: "base", numeric: true });

/** Recents keep their order of last activity unless sorted by name. */
export function arrangeRecents<Thread extends EnvironmentThreadShell>(
  threads: readonly Thread[],
  by: Sorts["recents"],
  filter: ListFilter,
) {
  const shown = threads.filter(
    (thread) =>
      hasText(filter, thread.title) &&
      (filter.status === "all" ||
        (filter.status === "needs"
          ? thread.hasPendingApprovals || thread.hasPendingUserInput
          : isThreadWorking(thread))),
  );
  return by === "name" ? shown.toSorted((a, b) => byName(a.title, b.title)) : shown;
}
