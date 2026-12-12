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
/** One Space dropped before or after another of its group. `sentAt`: the revision a write that
 * may have landed was sent against. */
const spaceMove = Schema.Struct({
  id: Schema.String,
  group: Schema.String,
  space: Schema.String,
  target: Schema.String,
  side: Schema.Literals(["before", "after"]),
  sentAt: Schema.NullOr(Schema.Int),
});

export type SpaceGroup = typeof group.Type;
type Change = typeof change.Type;
type Local = typeof local.Type;
type SpaceMove = typeof spaceMove.Type;
/** "again": could not be reached. "refused": said no. "off": this app has no feed. */
type Outcome = "done" | "again" | "refused" | "off";

const EMPTY: Local = { base: { version: 1, revision: 0, groups: [] }, edits: [] };
const STORAGE_KEY = "t3code:workspace-space-groups:v1";
// Moves wait under their own key, so an older build's decoder never meets them and drops its edits.
const MOVES_KEY = "t3code:workspace-space-moves:v1";
const decodeStored = Schema.decodeUnknownOption(stored);
const decodeLocal = Schema.decodeUnknownOption(Schema.fromJsonString(local));
const decodeConflict = Schema.decodeUnknownOption(Schema.Struct({ current: stored }));
const decodeMoves = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(spaceMove)));

/** Moves within the latest order; a move whose Space or target left the group does nothing. */
function applyMove(groups: readonly SpaceGroup[], move: SpaceMove): readonly SpaceGroup[] {
  return groups.map((group) => {
    const { spaces } = group;
    if (group.id !== move.group || move.space === move.target) return group;
    if (!spaces.includes(move.space) || !spaces.includes(move.target)) return group;
    const rest = spaces.filter((space) => space !== move.space);
    const at = rest.indexOf(move.target) + (move.side === "after" ? 1 : 0);
    return { ...group, spaces: rest.toSpliced(at, 0, move.space) };
  });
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
}) {
  const listeners = new Set<() => void>();
  let isSaved = true;
  let state = load();
  let moves = loadMoves();
  let groups = derive();
  let syncing: Promise<Outcome> | undefined;
  let outcome: Outcome = "again";
  /** The feed lost every group, and the saved ones are not back on it yet. */
  let wasReset = false;

  function load(): Local {
    return Option.getOrElse(decodeLocal(deps.storage.getItem(STORAGE_KEY)), () => EMPTY);
  }
  function loadMoves(): readonly SpaceMove[] {
    return Option.getOrElse(decodeMoves(deps.storage.getItem(MOVES_KEY)), () => []);
  }
  function derive() {
    const edited = state.edits.reduce(
      (list, { change }) => applyChange(list, change),
      state.base.groups,
    );
    return moves.reduce(applyMove, edited);
  }
  /** Reads what another tab saved, so neither tab drops the other's edits. */
  const latest = () => (isSaved ? load() : state);
  const latestMoves = () => (isSaved ? loadMoves() : moves);
  function update(
    next: (current: Local) => Local,
    nextMoves: (current: readonly SpaceMove[]) => readonly SpaceMove[] = (current) => current,
  ) {
    state = next(latest());
    moves = nextMoves(latestMoves());
    try {
      deps.storage.setItem(STORAGE_KEY, JSON.stringify(state));
      deps.storage.setItem(MOVES_KEY, JSON.stringify(moves));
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
    update((current) => {
      wasReset = found.revision < current.base.revision && found.groups.length === 0;
      return wasReset ? current : { ...current, base: found };
    });
  }
  const isUnsent = () => wasReset || state.edits.length > 0 || moves.length > 0;
  /** Marks moves as sent against `revision`, or as not sent with null. */
  const markMoves = (ids: ReadonlySet<string>, sentAt: number | null) =>
    update(
      (current) => current,
      (current) => current.map((move) => (ids.has(move.id) ? { ...move, sentAt } : move)),
    );

  async function run(): Promise<Outcome> {
    try {
      const read = await send();
      if (read.status === 404 || (read.status === 200 && read.value === null)) return "off";
      const found = read.status === 200 ? Option.getOrNull(decodeStored(read.value)) : null;
      if (!found) return failure(read.status);
      let { revision } = found;
      take(found);
      // A write whose reply was lost may have landed. Once the feed moved on, replaying its
      // moves could undo another machine's, so the feed's order stands.
      update(
        (current) => current,
        (current) =>
          current.flatMap((move) =>
            move.sentAt === null
              ? [move]
              : move.sentAt === revision
                ? [{ ...move, sentAt: null }]
                : [],
          ),
      );
      // Each conflict is another machine's edit landing first, so a few settle it.
      for (let turn = 0; turn < 5 && isUnsent(); turn += 1) {
        const sent = new Set(state.edits.map(({ id }) => id));
        const sentMoves = new Set(moves.map(({ id }) => id));
        markMoves(sentMoves, revision);
        const write = await send(JSON.stringify({ ...state.base, revision, groups }));
        const saved = write.status === 200 ? Option.getOrNull(decodeStored(write.value)) : null;
        const conflict =
          write.status === 409 ? Option.getOrNull(decodeConflict(write.value)) : null;
        if (saved) {
          wasReset = false;
          update(
            ({ edits }) => ({ base: saved, edits: edits.filter(({ id }) => !sent.has(id)) }),
            (current) => current.filter(({ id }) => !sentMoves.has(id)),
          );
          ({ revision } = saved);
        } else {
          // The feed answered, so the write did not land.
          markMoves(sentMoves, null);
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
      moves = latestMoves();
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
    /** Puts a Space where another of its group is: before it when it was above, else after it. */
    place(space: readonly string[], onto: readonly string[]) {
      const entryOf = (names: readonly string[]) =>
        groups.flatMap((group) => group.spaces.filter((entry) => names.includes(entry)))[0];
      const [from, to] = [entryOf(space), entryOf(onto)];
      const group = groups.find((each) => from !== undefined && each.spaces.includes(from));
      if (!group || from === undefined || to === undefined || from === to) return;
      if (!group.spaces.includes(to)) return;
      const side = group.spaces.indexOf(from) < group.spaces.indexOf(to) ? "after" : "before";
      const move: SpaceMove = {
        id: deps.newId(),
        group: group.id,
        space: from,
        target: to,
        side,
        sentAt: null,
      };
      update(
        (current) => current,
        (current) => [...current, move],
      );
      deps.onEdit?.();
    },
    /** `spaces` is every name one Space goes by; the first is kept. */
    assign(spaces: readonly [string, ...string[]], group: string | null) {
      add({ type: "assign", spaces, group });
    },
  };
}
