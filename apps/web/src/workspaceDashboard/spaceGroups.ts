import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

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
const sameOrder = (left: readonly string[] | undefined, right: readonly string[]) =>
  left !== undefined && left.join("\n") === right.join("\n");

export function validGroupName(name: string) {
  return (
    name.trim().length > 0 &&
    name.trim().length <= 256 &&
    !/[\u0000-\u001f\u007f]/.test(name.trim())
  );
}

function applyChange(groups: readonly SpaceGroup[], change: Change): readonly SpaceGroup[] {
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
  /** A Space move did not reach the feed, so the feed's order is back on screen. */
  readonly onMoveLost?: () => void;
  readonly onConflict?: () => void;
  readonly onInvalidName?: (name: string) => void;
}) {
  const listeners = new Set<() => void>();
  const invalidNames = new Map<string, string>();
  let isSaved = true;
  let state = load();
  /** The order a Space move is writing, shown until the feed answers. Never saved or sent again. */
  let moving: SpaceGroup | null = null;
  let groups = derive();
  let syncing: Promise<Outcome> | undefined;
  let outcome: Outcome = "again";
  /** A feed answered with groups, so a Space move has somewhere to be written. */
  let hasFeed = false;
  /** The feed lost every group, and the saved ones are not back on it yet. */
  let wasReset = false;

  function load(): Local {
    const saved = Option.getOrElse(decodeLocal(deps.storage.getItem(STORAGE_KEY)), () => EMPTY);
    return {
      ...saved,
      edits: saved.edits.filter(({ id, change }) => {
        if (!("name" in change) || validGroupName(change.name)) return true;
        invalidNames.set(id, change.name);
        return false;
      }),
    };
  }
  /** The feed's last answer with the queued edits on top: all a write may carry. */
  function edited() {
    return state.edits.reduce((list, { change }) => applyChange(list, change), state.base.groups);
  }
  function derive() {
    const move = moving;
    if (!move) return edited();
    return edited().map((group) =>
      group.id === move.id && sameOrder(group.spaces.toSorted(), move.spaces.toSorted())
        ? { ...group, spaces: move.spaces }
        : group,
    );
  }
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
    groups = derive();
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
    let conflict = false;
    update((current) => {
      wasReset = found.revision < current.base.revision && found.groups.length === 0;
      if (wasReset) return current;
      // A write can land even if its response was lost. Rebase independent edits only.
      let previous = current.base.groups;
      let rebased = found.groups;
      const edits = current.edits.filter(({ change }) => {
        const before = previous;
        previous = applyChange(previous, change);
        const keep = () => {
          rebased = applyChange(rebased, change);
          return true;
        };
        if (change.type === "create") return keep();
        if (change.type === "remove") {
          const remote = rebased.find((group) => group.id === change.group);
          if (!remote) return false;
          const original = before.find((group) => group.id === change.group);
          if (original?.name === remote.name && sameOrder(original.spaces, remote.spaces))
            return keep();
          conflict = true;
          return false;
        }
        if (change.type === "move") {
          const ids = (groups: readonly SpaceGroup[]) => groups.map((group) => group.id);
          const order = ids(rebased);
          if (sameOrder(ids(before), order)) return keep();
          if (!sameOrder(ids(previous), order)) conflict = true;
          return false;
        }
        const field = (list: readonly SpaceGroup[]) =>
          change.type === "rename"
            ? list.find((group) => group.id === change.group)?.name
            : (list.find((group) => group.spaces.some((space) => change.spaces.includes(space)))
                ?.id ?? null);
        const remote = field(rebased);
        if (remote === field(before)) return keep();
        if (remote !== (change.type === "rename" ? change.name : change.group)) conflict = true;
        return false;
      });
      return { base: found, edits };
    });
    if (conflict) deps.onConflict?.();
  }
  const isUnsent = () => wasReset || state.edits.length > 0;
  /** Takes a saved write's answer; edits it carried are on the feed now. */
  function saved(found: typeof stored.Type, sent: ReadonlySet<string>) {
    wasReset = false;
    update(({ edits }) => ({ base: found, edits: edits.filter(({ id }) => !sent.has(id)) }));
  }

  async function run(): Promise<Outcome> {
    if (invalidNames.size) {
      update((current) => current);
      for (const name of invalidNames.values()) deps.onInvalidName?.(name);
      invalidNames.clear();
    }
    try {
      const read = await send();
      if (read.status === 404 || (read.status === 200 && read.value === null)) {
        hasFeed = false;
        return "off";
      }
      const found = read.status === 200 ? Option.getOrNull(decodeStored(read.value)) : null;
      if (!found) return failure(read.status);
      hasFeed = true;
      let { revision } = found;
      take(found);
      // Each conflict is another machine's edit landing first, so a few settle it.
      for (let turn = 0; turn < 5 && isUnsent(); turn += 1) {
        const sent = new Set(state.edits.map(({ id }) => id));
        const write = await send(JSON.stringify({ ...state.base, revision, groups: edited() }));
        const done = write.status === 200 ? Option.getOrNull(decodeStored(write.value)) : null;
        const conflict =
          write.status === 409 ? Option.getOrNull(decodeConflict(write.value)) : null;
        if (done) {
          saved(done, sent);
          ({ revision } = done);
        } else {
          if (!conflict) return failure(write.status);
          take(conflict.current);
          ({ revision } = conflict.current);
        }
      }
      return isUnsent() ? "again" : "done";
    } catch {
      return "again";
    }
  }

  return {
    read: () => groups,
    /** Why some groups are only here so far, or null once the server has them all. */
    /** Whether Spaces can be moved: only a feed keeps their order, and moves are never queued. */
    canMove: () => hasFeed,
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
      groups = derive();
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
      if (!validGroupName(name)) return null;
      const group = deps.newId();
      add({ type: "create", group, name: name.trim() });
      return group;
    },
    rename(group: string | null, name: string) {
      if (group !== null && validGroupName(name)) add({ type: "rename", group, name: name.trim() });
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
    /**
     * Puts a Space where another of its group is: before it when it was above, else after it.
     * The feed gives no receipt for a write, so a move is written once and never replayed: when
     * it can't be confirmed, the feed's order comes back and `onMoveLost` says so.
     */
    async place(space: readonly string[], onto: readonly string[]) {
      const entryOf = (names: readonly string[]) =>
        groups.flatMap((group) => group.spaces.filter((entry) => names.includes(entry)))[0];
      const [from, to] = [entryOf(space), entryOf(onto)];
      const group = groups.find((each) => from !== undefined && each.spaces.includes(from));
      if (!group || from === undefined || to === undefined || from === to) return;
      if (!group.spaces.includes(to)) return;
      const rest = group.spaces.filter((entry) => entry !== from);
      const at = rest.indexOf(to) + (group.spaces.indexOf(from) < group.spaces.indexOf(to) ? 1 : 0);
      const move = { ...group, spaces: rest.toSpliced(at, 0, from) };
      const sent = new Set(state.edits.map(({ id }) => id));
      const body = edited().map((each) => (each.id === move.id ? move : each));
      moving = move;
      groups = derive();
      notify();
      // Any answer but a saved one can't say whether the write landed, so the feed decides.
      const answer = async (write?: string) => {
        const reply = await send(write).catch(() => null);
        return reply?.status === 200 ? Option.getOrNull(decodeStored(reply.value)) : null;
      };
      const done = await answer(JSON.stringify({ ...state.base, groups: body }));
      if (done) saved(done, sent);
      const found = done ?? (await answer());
      if (found && !done) take(found);
      const landed = sameOrder(found?.groups.find(({ id }) => id === move.id)?.spaces, move.spaces);
      if (moving === move) moving = null;
      groups = derive();
      notify();
      if (!landed) deps.onMoveLost?.();
    },
    /** `spaces` is every name one Space goes by; the first is kept. */
    assign(spaces: readonly [string, ...string[]], group: string | null) {
      add({ type: "assign", spaces, group });
    },
  };
}
