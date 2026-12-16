import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const SORTS = {
  recents: ["activity", "name"],
  spaces: ["manual", "name", "activity"],
  groups: ["manual", "name", "activity"],
  skills: ["name", "agent"],
} as const;
const listFilter = Schema.Struct({
  text: Schema.String,
  status: Schema.Literals(["all", "needs", "working"]),
});
// Its status is an agent's name, or "all".
const skillFilter = Schema.Struct({ text: Schema.String, status: Schema.String });
const prefs = Schema.Struct({
  sorts: Schema.Struct({
    recents: Schema.Literals(SORTS.recents),
    spaces: Schema.Literals(SORTS.spaces),
    groups: Schema.Literals(SORTS.groups),
    skills: Schema.Literals(SORTS.skills),
  }),
  filters: Schema.Struct({ recents: listFilter, spaces: listFilter, skills: skillFilter }),
});
export type ListFilter = typeof listFilter.Type;
export type SkillFilter = typeof skillFilter.Type;
export type Sorts = (typeof prefs.Type)["sorts"];
type Filters = (typeof prefs.Type)["filters"];
const NO_FILTER: ListFilter = { text: "", status: "all" };
const DEFAULTS: typeof prefs.Type = {
  sorts: { recents: "activity", spaces: "manual", groups: "manual", skills: "name" },
  filters: { recents: NO_FILTER, spaces: NO_FILTER, skills: NO_FILTER },
};
type Prefs = typeof prefs.Type;
// Each choice has its own key, so two open tabs never write over each other's other choices.
const PREFS_KEY = "t3code:workspace-sidebar-lists:v1";
const decodeFilter: {
  readonly [L in keyof Filters]: (input: unknown) => Option.Option<Filters[L]>;
} = {
  recents: Schema.decodeUnknownOption(Schema.fromJsonString(listFilter)),
  spaces: Schema.decodeUnknownOption(Schema.fromJsonString(listFilter)),
  skills: Schema.decodeUnknownOption(Schema.fromJsonString(skillFilter)),
};

function readPrefs(storage: Pick<Storage, "getItem">): Prefs {
  const get = (key: string) => storage.getItem(`${PREFS_KEY}:${key}`);
  const sort = <L extends keyof Sorts>(list: L) =>
    (SORTS[list] as readonly Sorts[L][]).find((by) => by === get(`sort:${list}`)) ??
    DEFAULTS.sorts[list];
  const filter = <L extends keyof Filters>(list: L): Filters[L] =>
    Option.getOrElse(decodeFilter[list](get(`filter:${list}`)), () => NO_FILTER);
  return {
    sorts: {
      recents: sort("recents"),
      spaces: sort("spaces"),
      groups: sort("groups"),
      skills: sort("skills"),
    },
    filters: { recents: filter("recents"), spaces: filter("spaces"), skills: filter("skills") },
  };
}

/** Each list's sort and filter, kept on this machine only. */
export function createListPrefs(storage: Pick<Storage, "getItem" | "setItem">) {
  const listeners = new Set<() => void>();
  let value = readPrefs(storage);
  function set(key: string, stored: string, next: Prefs) {
    value = next;
    try {
      storage.setItem(`${PREFS_KEY}:${key}`, stored);
    } catch {
      // Storage is full or blocked: the choice still holds until the app closes.
    }
    for (const listener of listeners) listener();
  }
  return {
    read: () => value,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Takes in what another tab chose. */
    reload: () => {
      const next = readPrefs(storage);
      if (JSON.stringify(next) === JSON.stringify(value)) return;
      value = next;
      for (const listener of listeners) listener();
    },
    sort: <L extends keyof Sorts>(list: L, by: Sorts[L]) =>
      set(`sort:${list}`, by, { ...value, sorts: { ...value.sorts, [list]: by } }),
    filter: <L extends keyof Filters>(list: L, filter: Filters[L]) =>
      set(`filter:${list}`, JSON.stringify(filter), {
        ...value,
        filters: { ...value.filters, [list]: filter },
      }),
  };
}

export const isFiltering = ({ text, status }: SkillFilter) => !!text.trim() || status !== "all";
export const hasText = (filter: Pick<SkillFilter, "text">, ...names: readonly string[]) =>
  names.some((name) => name.toLowerCase().includes(filter.text.trim().toLowerCase()));
export const byName = (left: string, right: string) =>
  left.localeCompare(right, undefined, { sensitivity: "base", numeric: true });

type RecentRow = {
  readonly key: string;
  readonly title: string;
  readonly thread: EnvironmentThreadShell | null;
};

/**
 * Drafts, then chats in their order of last activity, unless sorted by name. `waiting` are the
 * chats Needs me lists instead, which only its status filter brings back.
 */
export function arrangeRecents<Row extends RecentRow>(
  lists: {
    readonly drafts: readonly Row[];
    readonly threads: readonly Row[];
    readonly waiting: readonly Row[];
  },
  by: Sorts["recents"],
  filter: ListFilter,
) {
  const listed = new Set(lists.threads.map(({ key }) => key));
  const rows = [
    ...lists.drafts,
    ...(filter.status === "needs" ? lists.waiting.filter(({ key }) => !listed.has(key)) : []),
    ...lists.threads,
  ].filter(
    ({ title, thread }) =>
      hasText(filter, title) &&
      (filter.status === "all" ||
        (thread !== null &&
          (filter.status === "needs"
            ? thread.hasPendingApprovals ||
              thread.hasPendingUserInput ||
              thread.pendingSubagentRequest != null
            : isThreadWorking(thread)))),
  );
  return by === "name" ? rows.toSorted((a, b) => byName(a.title, b.title)) : rows;
}
