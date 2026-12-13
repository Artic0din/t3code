import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";

export interface SkillQueueView<A> {
  /** Each source's last answer; a failure keeps the last good one as its previous success. */
  readonly answers: ReadonlyMap<string, AsyncResult.AsyncResult<A, unknown>>;
  /** Most recent successful scan among the sources currently on screen. */
  readonly lastScan: number | undefined;
  /** Planned sources waiting their turn or being asked. */
  readonly busy: ReadonlySet<string>;
}

/** The machine's signal when a good answer was asked, and when, in ms. */
interface Checked {
  readonly signal: string;
  readonly checkedAt: number;
}

interface Answer<A> {
  readonly result: AsyncResult.AsyncResult<A, unknown>;
  /** The good value's; a failure keeps it, so it never counts as current itself. */
  readonly checked: Checked | undefined;
}

const decodeEntry = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ signal: Schema.String, checkedAt: Schema.Number, value: Schema.Unknown }),
  ),
);

/**
 * Asks each machine at most `cap` questions at a time, in order, once its signal is known. It
 * outlives the page, so a question still out when its source leaves the plan counts until it
 * answers. Good answers are stored with the signal and time they were asked under.
 */
export function createSkillQueue<A>(options: {
  readonly cap: number;
  /**
   * A question unanswered this long shows as failed, and its `deadline` signal aborts; its slot
   * stays taken until it answers. One waiting its turn this long, from when it was queued or
   * Refresh was tapped, shows as failed too and keeps its turn.
   */
  readonly timeoutMs: number;
  /** A good answer this old is asked again when the page next shows it; its row stays meanwhile. */
  readonly maxAgeMs: number;
  readonly machineOf: (key: string) => string;
  /** `fresh` asks past the machine's own cache, for Refresh. An ask in steps stops at `deadline`. */
  readonly ask: (
    key: string,
    fresh: boolean,
    deadline: AbortSignal,
  ) => Promise<AsyncResult.AsyncResult<A, unknown>>;
  readonly cache: {
    /** Read on each use, since reading `localStorage` itself can throw. */
    readonly storage: () => Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;
    readonly name: string;
    /** Raised when the answer's shape changes, which drops every entry of another version. */
    readonly version: number;
    /** Stored entries past this many characters are dropped, oldest first. */
    readonly budget: number;
    readonly decode: (value: unknown) => Option.Option<A>;
  };
}) {
  const { name, budget } = options.cache;
  const prefix = `${name}:v${options.cache.version}:`;
  // A late one shows as failed until its turn comes.
  type Queued = {
    readonly key: string;
    fresh: boolean;
    late: boolean;
    wait?: ReturnType<typeof setTimeout>;
  };
  // A complete plan that drops a question's source while it is out discards its reply, as does
  // its deadline.
  type Out = { readonly fresh: boolean; dropped: boolean; readonly deadline: AbortController };
  type Machine = { readonly inFlight: Map<string, Out>; queue: Queued[] };
  const machines = new Map<string, Machine>();
  const answers = new Map<string, Answer<A>>();
  // Each stored entry's size in characters.
  const stored = new Map<string, number>();
  const signals = new Map<string, string>();
  const listeners = new Set<() => void>();
  let planned = new Set<string>();
  let view: SkillQueueView<A> = { answers: new Map(), lastScan: undefined, busy: new Set() };

  // Storage can be blocked or full; the cache then keeps less and the page still works.
  const attempt = <T>(use: (storage: ReturnType<typeof options.cache.storage>) => T) => {
    try {
      return use(options.cache.storage());
    } catch {
      return undefined;
    }
  };
  const forget = (key: string) => {
    stored.delete(key);
    attempt((storage) => storage.removeItem(prefix + key));
  };
  // Shown answers stay until the app closes; only their stored copies go, newest kept first.
  const trim = () => {
    const age = (key: string) => answers.get(key)?.checked?.checkedAt ?? 0;
    let used = 0;
    for (const key of [...stored.keys()].toSorted((a, b) => age(b) - age(a))) {
      const size = stored.get(key)!;
      if (used + size > budget) forget(key);
      else used += size;
    }
  };
  // Stored keys are untrusted: one that names no machine is dropped.
  const namesMachine = (key: string) => {
    try {
      return typeof options.machineOf(key) === "string";
    } catch {
      return false;
    }
  };

  const entries =
    attempt((storage) =>
      Array.from({ length: storage.length }, (_, index) => storage.key(index))
        .filter((key): key is string => key !== null && key.startsWith(`${name}:`))
        .map((key) => [key, storage.getItem(key)] as const),
    ) ?? [];
  for (const [key, raw] of entries) {
    const source = key.slice(prefix.length);
    const entry =
      key.startsWith(prefix) && namesMachine(source)
        ? Option.flatMap(decodeEntry(raw), ({ value, ...checked }) =>
            Option.map(options.cache.decode(value), (decoded) => ({ checked, decoded })),
          )
        : Option.none();
    if (Option.isNone(entry)) {
      attempt((storage) => storage.removeItem(key));
      continue;
    }
    answers.set(source, {
      result: AsyncResult.success(entry.value.decoded),
      checked: entry.value.checked,
    });
    stored.set(source, key.length + raw!.length);
  }
  trim();
  // Each key has its own entry, so two open tabs never write over each other's answers.
  const save = (key: string, value: A, checked: Checked) => {
    const held = decodeEntry(attempt((storage) => storage.getItem(prefix + key)));
    // Another tab may have stored an answer asked after this one.
    if (Option.exists(held, (entry) => entry.checkedAt > checked.checkedAt)) return;
    const raw = JSON.stringify({ ...checked, value });
    const saved = attempt((storage) => {
      storage.setItem(prefix + key, raw);
      return true;
    });
    if (saved !== true) {
      // An older entry left behind would come back as current after a reload.
      forget(key);
      return;
    }
    stored.set(key, prefix.length + key.length + raw.length);
    trim();
  };

  const machine = (key: string) => {
    const id = options.machineOf(key);
    const found: Machine = machines.get(id) ?? { inFlight: new Map(), queue: [] };
    machines.set(id, found);
    return found;
  };
  // Out and not past its deadline, so its answer is still to come.
  const asking = (key: string) => machine(key).inFlight.get(key)?.deadline.signal.aborted === false;
  const outdated = (key: string) => {
    const signal = signals.get(options.machineOf(key));
    return signal !== undefined && answers.get(key)?.checked?.signal !== signal;
  };
  // Whether the page asks a source again when it starts showing it.
  const due = (key: string) => {
    const answer = answers.get(key);
    return (
      answer?.checked === undefined ||
      answer.result._tag === "Failure" ||
      outdated(key) ||
      Date.now() - answer.checked.checkedAt >= options.maxAgeMs
    );
  };
  const fail = (key: string, cause: Cause.Cause<unknown>) => {
    const previous = answers.get(key);
    answers.set(key, {
      result: AsyncResult.failureWithPrevious(cause, {
        previous: Option.fromNullishOr(previous?.result),
      }),
      checked: previous?.checked,
    });
  };
  const late = () => Cause.fail(new Error("No answer in time."));
  // A Refresh tap starts a queued source's wait again.
  const wait = (found: Machine, item: Queued) => {
    clearTimeout(item.wait);
    item.late = false;
    item.wait = setTimeout(() => {
      if (!found.queue.includes(item)) return;
      item.late = true;
      fail(item.key, late());
      publish();
    }, options.timeoutMs);
  };
  const enqueue = (key: string, fresh = false) => {
    const found = machine(key);
    const queued = found.queue.find((item) => item.key === key);
    if (queued === undefined) {
      const item: Queued = { key, fresh, late: false };
      found.queue.push(item);
      wait(found, item);
    } else {
      queued.fresh ||= fresh;
      if (fresh) wait(found, queued);
    }
  };
  const store = (key: string, result: AsyncResult.AsyncResult<A, unknown>, checked: Checked) => {
    if (result._tag === "Failure") return fail(key, result.cause);
    answers.set(key, { result, checked });
    if (result._tag === "Success") save(key, result.value, checked);
  };
  const publish = () => {
    let lastScan: number | undefined;
    for (const key of planned) {
      const checked = answers.get(key)?.checked;
      if (checked && (lastScan === undefined || checked.checkedAt > lastScan))
        lastScan = checked.checkedAt;
    }
    view = {
      lastScan,
      answers: new Map([...answers].map(([key, { result }]) => [key, result])),
      busy: new Set(
        [...planned].filter(
          (key) => asking(key) || machine(key).queue.some((item) => item.key === key && !item.late),
        ),
      ),
    };
    for (const listener of listeners) listener();
  };
  const pump = () => {
    for (const [id, { inFlight, queue }] of machines) {
      const signal = signals.get(id);
      // Until the machine's signal is known, no answer could say what it was asked under.
      if (signal === undefined) continue;
      // A source asked again while out waits for its answer, so it is never asked twice at once.
      while (inFlight.size < options.cap) {
        const next = queue.find(({ key }) => !inFlight.has(key));
        if (next === undefined) break;
        queue.splice(queue.indexOf(next), 1);
        const { key, fresh } = next;
        const out: Out = { fresh, dropped: false, deadline: new AbortController() };
        inFlight.set(key, out);
        const checked: Checked = { signal, checkedAt: Date.now() };
        // The machine may still be working on it, so it keeps its slot until it answers.
        const expire = setTimeout(() => {
          out.deadline.abort();
          fail(key, late());
          publish();
        }, options.timeoutMs);
        const settle = (result: AsyncResult.AsyncResult<A, unknown>) => {
          clearTimeout(expire);
          inFlight.delete(key);
          if (!out.dropped && !out.deadline.signal.aborted) store(key, result, checked);
          if (planned.has(key) && (out.dropped || signals.get(id) !== signal)) enqueue(key);
          pump();
          publish();
        };
        options
          .ask(key, fresh, out.deadline.signal)
          .then(settle, (error: unknown) => settle(AsyncResult.fail(error)));
      }
    }
  };
  const update = () => {
    pump();
    publish();
  };
  publish();

  return {
    read: () => view,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /**
     * The sources the page shows. One it starts showing is asked if it is due. A complete plan
     * also forgets the sources it dropped on machines it still reaches, replies still out
     * included; a machine it does not reach keeps them for when it is back.
     */
    plan(keys: ReadonlyArray<string>, { complete = false } = {}) {
      const next = new Set(keys);
      for (const key of next) {
        // One still out brings its answer, so asking it again would ask twice.
        if (planned.has(key) || asking(key)) continue;
        if (due(key)) enqueue(key);
      }
      for (const [id, found] of machines) {
        found.queue = found.queue.filter(({ key }) => next.has(key));
        if (found.queue.length === 0 && found.inFlight.size === 0) machines.delete(id);
      }
      if (complete) {
        const reached = new Set([...next].map(options.machineOf));
        for (const [id, { inFlight }] of machines) {
          if (!reached.has(id)) continue;
          for (const [key, out] of inFlight) if (!next.has(key)) out.dropped = true;
        }
        for (const key of answers.keys()) {
          if (next.has(key) || !reached.has(options.machineOf(key))) continue;
          answers.delete(key);
          forget(key);
        }
      }
      planned = next;
      update();
    },
    /** What a machine's answers depend on; a change asks its planned sources again. */
    signal(machineId: string, value: string) {
      const previous = signals.get(machineId);
      signals.set(machineId, value);
      if (previous === value) return;
      for (const key of planned) {
        if (options.machineOf(key) !== machineId || machine(key).inFlight.has(key)) continue;
        if (due(key)) enqueue(key);
      }
      update();
    },
    /** Asks every planned source again past the machines' caches, through the same cap. */
    refresh() {
      for (const key of planned) {
        if (!asking(key) || machine(key).inFlight.get(key)?.fresh !== true) enqueue(key, true);
      }
      update();
    },
  };
}
