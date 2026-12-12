import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const SORTS = {
  recents: ["activity", "name"],
  spaces: ["manual", "name", "activity"],
  groups: ["manual", "name", "activity"],
} as const;
export type Sorts = { readonly [List in keyof typeof SORTS]: (typeof SORTS)[List][number] };
const sortList = Schema.Literals(["recents", "spaces", "groups"]);
const sortBy = Schema.Literals(["activity", "name", "manual"]);
// The feed keeps only groups, so the sorts ride in one it never shows, as "list=by" entries.
const SORTS_GROUP = { id: "t3code:sidebar-sorts", name: "Sidebar sorts" };

const group = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  spaces: Schema.Array(Schema.String),
});
const stored = Schema.Struct({
  version: Schema.Literal(1),
  revision: Schema.Int,
  groups: Schema.Array(group),
});
// Edits are kept as what the user did, so they can be redone on top of another machine's change.
// Redoing one that already landed changes nothing.
const change = Schema.Union([
  Schema.Struct({ type: Schema.Literal("create"), group: Schema.String, name: Schema.String }),
  Schema.Struct({ type: Schema.Literal("rename"), group: Schema.String, name: Schema.String }),
  Schema.Struct({ type: Schema.Literal("remove"), group: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("move"),
    group: Schema.String,
    before: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("place"),
    space: Schema.String,
    before: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({ type: Schema.Literal("sort"), list: sortList, by: sortBy }),
  Schema.Struct({
    type: Schema.Literal("assign"),
    spaces: Schema.Array(Schema.String),
    group: Schema.NullOr(Schema.String),
  }),
]);
const edit = Schema.Struct({ id: Schema.String, change });
const local = Schema.Struct({ base: stored, edits: Schema.Array(edit) });

export type SpaceGroup = typeof group.Type;
type Change = typeof change.Type;
type Local = typeof local.Type;
/** "again": could not be reached. "refused": said no. "off": this app has no feed. */
type Outcome = "done" | "again" | "refused" | "off";

const EMPTY: Local = { base: { version: 1, revision: 0, groups: [] }, edits: [] };
const STORAGE_KEY = "t3code:workspace-space-groups:v1";
const decodeStored = Schema.decodeUnknownOption(stored);
const decodeLocal = Schema.decodeUnknownOption(Schema.fromJsonString(local));
const decodeConflict = Schema.decodeUnknownOption(Schema.Struct({ current: stored }));

function applyChange(groups: readonly SpaceGroup[], change: Change): readonly SpaceGroup[] {
  if (change.type === "place") {
    return groups.map((group) => {
      if (!group.spaces.includes(change.space)) return group;
      const rest = group.spaces.filter((space) => space !== change.space);
      const at = change.before === null ? rest.length : rest.indexOf(change.before);
      return at === -1 ? group : { ...group, spaces: rest.toSpliced(at, 0, change.space) };
    });
  }
  if (change.type === "sort") {
    const entry = `${change.list}=${change.by}`;
    const kept = groups.find(({ id }) => id === SORTS_GROUP.id) ?? { ...SORTS_GROUP, spaces: [] };
    const spaces = [...kept.spaces.filter((at) => !at.startsWith(`${change.list}=`)), entry];
    return [...groups.filter((group) => group !== kept), { ...kept, spaces }];
  }
  const here = change.group === null ? -1 : groups.findIndex(({ id }) => id === change.group);
  const target = groups[here];
  switch (change.type) {
    case "create":
      return target ? groups : [...groups, { id: change.group, name: change.name, spaces: [] }];
    case "rename":
      return groups.map((group) => (group === target ? { ...group, name: change.name } : group));
    case "remove":
      return groups.filter((group) => group !== target);
    case "move": {
      if (!target) return groups;
      const rest = groups.filter((group) => group !== target);
      const at = rest.findIndex(({ id }) => id === change.before);
      return rest.toSpliced(at === -1 ? rest.length : at, 0, target);
    }
    case "assign":
      if (change.group !== null && !target) return groups;
      return groups.map((group) => {
        const others = group.spaces.filter((space) => !change.spaces.includes(space));
        if (group !== target) {
          return others.length === group.spaces.length ? group : { ...group, spaces: others };
        }
        return group.spaces.includes(change.spaces[0]!)
          ? group
          : { ...group, spaces: [...others, change.spaces[0]!] };
      });
  }
}

/** The owner's groups of Spaces: kept here, edited at once, and matched with every machine. */
export function createSpaceGroups(deps: {
  readonly storage: Pick<Storage, "getItem" | "setItem">;
  readonly origin: () => Promise<string | null>;
  readonly request: (url: string, init?: RequestInit) => Promise<Response>;
  readonly newId: () => string;
  readonly onEdit?: () => void;
}) {
  const listeners = new Set<() => void>();
  let isSaved = true;
  let state = load();
  let all: readonly SpaceGroup[] = [];
  let groups: readonly SpaceGroup[] = [];
  let sorts: Sorts = { recents: "activity", spaces: "manual", groups: "manual" };
  refresh();
  let syncing: Promise<Outcome> | undefined;
  let outcome: Outcome = "again";
  /** The feed lost every group, and the saved ones are not back on it yet. */
  let wasReset = false;

  function load(): Local {
    return Option.getOrElse(decodeLocal(deps.storage.getItem(STORAGE_KEY)), () => EMPTY);
  }
  function refresh() {
    all = state.edits.reduce((list, { change }) => applyChange(list, change), state.base.groups);
    groups = all.filter(({ id }) => id !== SORTS_GROUP.id);
    const kept = all.find(({ id }) => id === SORTS_GROUP.id)?.spaces ?? [];
    const pick = <By extends string>(list: keyof Sorts, options: readonly [By, ...By[]]) =>
      options.find((by) => kept.includes(`${list}=${by}`)) ?? options[0];
    const next = {
      recents: pick("recents", SORTS.recents),
      spaces: pick("spaces", SORTS.spaces),
      groups: pick("groups", SORTS.groups),
    };
    if (JSON.stringify(next) !== JSON.stringify(sorts)) sorts = next;
  }
  /** Which of a Space's names its group keeps. */
  const entryOf = (names: readonly string[]) =>
    groups.flatMap((group) => group.spaces.filter((space) => names.includes(space)))[0];
  /** Reads what another tab saved, so neither tab drops the other's edits. */
  const latest = () => (isSaved ? load() : state);
  function update(next: (current: Local) => Local) {
    state = next(latest());
    try {
      deps.storage.setItem(STORAGE_KEY, JSON.stringify(state));
      isSaved = true;
    } catch {
      // Storage is full or blocked: the groups still work until the app closes.
      isSaved = false;
    }
    refresh();
    notify();
  }
  function notify() {
    for (const listener of listeners) listener();
  }
  function add(change: Change) {
    const edit = { id: deps.newId(), change };
    update((current) => ({ ...current, edits: [...current.edits, edit] }));
    deps.onEdit?.();
  }

  async function send(body?: string) {
    const origin = await deps.origin();
    if (origin === null) throw new TypeError("The server's address can't be read.");
    const response = await deps.request(new URL("/v1/space-groups", origin).href, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      ...(body === undefined
        ? {}
        : { method: "POST", headers: { "content-type": "application/json" }, body }),
    });
    const value: unknown = await response.json().catch(() => null);
    return { status: response.status, value };
  }
  const failure = (status: number) =>
    status === 408 || status === 429 || status >= 500 ? "again" : "refused";

  /** Takes the feed as it is, except that a reset one gets the saved groups back. */
  function take(found: typeof stored.Type) {
    update((current) => {
      wasReset = found.revision < current.base.revision && found.groups.length === 0;
      return wasReset ? current : { ...current, base: found };
    });
  }
  const isUnsent = () => wasReset || state.edits.length > 0;

  async function run(): Promise<Outcome> {
    try {
      const read = await send();
      if (read.status === 404 || (read.status === 200 && read.value === null)) return "off";
      const found = read.status === 200 ? Option.getOrNull(decodeStored(read.value)) : null;
      if (!found) return failure(read.status);
      let { revision } = found;
      take(found);
      // Each conflict is another machine's edit landing first, so a few settle it.
      for (let turn = 0; turn < 5 && isUnsent(); turn += 1) {
        const sent = new Set(state.edits.map(({ id }) => id));
        const write = await send(JSON.stringify({ ...state.base, revision, groups: all }));
        const saved = write.status === 200 ? Option.getOrNull(decodeStored(write.value)) : null;
        const conflict =
          write.status === 409 ? Option.getOrNull(decodeConflict(write.value)) : null;
        if (saved) {
          wasReset = false;
          update(({ edits }) => ({ base: saved, edits: edits.filter(({ id }) => !sent.has(id)) }));
          ({ revision } = saved);
        } else if (conflict) {
          take(conflict.current);
          ({ revision } = conflict.current);
        } else return failure(write.status);
      }
      return isUnsent() ? "again" : "done";
    } catch {
      return "again";
    }
  }

  return {
    read: () => groups,
    sorts: () => sorts,
    /** A choice the list does not offer reads as its default. */
    sort(list: keyof Sorts, by: Sorts[keyof Sorts]) {
      add({ type: "sort", list, by });
    },
    /** Puts a Space where another of its group is: before it when it was above, else after it. */
    place(space: readonly string[], onto: readonly string[]) {
      const [from, to] = [entryOf(space), entryOf(onto)];
      const list = groups.find((group) => from && group.spaces.includes(from))?.spaces ?? [];
      if (from === undefined || to === undefined || from === to || !list.includes(to)) return;
      const before =
        list.indexOf(from) < list.indexOf(to) ? (list[list.indexOf(to) + 1] ?? null) : to;
      add({ type: "place", space: from, before });
    },
    /** Why some groups are only here so far, or null once the server has them all. */
    unsent: () => {
      if (!isUnsent()) return null;
      return outcome === "done" ? "again" : outcome;
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Takes in what another tab saved. */
    reload: () => {
      state = latest();
      refresh();
      notify();
    },
    sync: () =>
      (syncing ??= run().then((result) => {
        syncing = undefined;
        outcome = result;
        notify();
        return result;
      })),
    create(name: string) {
      if (!name.trim()) return null;
      const group = deps.newId();
      add({ type: "create", group, name: name.trim() });
      return group;
    },
    rename(group: string | null, name: string) {
      if (group !== null && name.trim()) add({ type: "rename", group, name: name.trim() });
    },
    remove(group: string | null) {
      if (group !== null) add({ type: "remove", group });
    },
    /** One place up (-1) or down (1). */
    move(group: string | null, by: -1 | 1) {
      const at = groups.findIndex(({ id }) => id === group);
      if (group === null || at === -1 || !groups[at + by]) return;
      add({ type: "move", group, before: groups[by === -1 ? at - 1 : at + 2]?.id ?? null });
    },
    /** `spaces` is every name one Space goes by; the first is kept. */
    assign(spaces: readonly [string, ...string[]], group: string | null) {
      add({ type: "assign", spaces, group });
    },
  };
}
