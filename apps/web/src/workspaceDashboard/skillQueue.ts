import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";

export interface SkillQueueView<A> {
  /** Each source's last answer; a failure keeps the last good one as its previous success. */
  readonly answers: ReadonlyMap<string, AsyncResult.AsyncResult<A, unknown>>;
  /** Planned sources waiting their turn or being asked. */
  readonly busy: ReadonlySet<string>;
}

interface Answer<A> {
  readonly result: AsyncResult.AsyncResult<A, unknown>;
  /** The machine's signal when this was asked; unknown until the machine first sends one. */
  readonly signal: string | undefined;
}

const decodeEntry = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ signal: Schema.String, value: Schema.Unknown })),
);

/**
 * Asks each machine at most `cap` questions at a time, in order. It outlives the page, so a
 * question still out when its source leaves the plan counts until it answers. Good answers are
 * stored with the signal they were asked under, and a source is asked again only when it has no
 * good answer, its machine's signal moved on, or the page refreshes it.
 */
export function createSkillQueue<A>(options: {
  readonly cap: number;
  /** A question unanswered this long fails, freeing its machine's slot. */
  readonly timeoutMs: number;
  readonly machineOf: (key: string) => string;
  readonly ask: (key: string) => Promise<AsyncResult.AsyncResult<A, unknown>>;
  readonly cache: {
    readonly storage: Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;
    readonly name: string;
    /** Raised when the answer's shape changes, which drops every entry of another version. */
    readonly version: number;
    readonly decode: (value: unknown) => Option.Option<A>;
  };
}) {
  const { storage, name } = options.cache;
  const prefix = `${name}:v${options.cache.version}:`;
  // Each question out, with the signal it was asked under.
  type Machine = { readonly inFlight: Map<string, string | undefined>; queue: string[] };
  const machines = new Map<string, Machine>();
  const answers = new Map<string, Answer<A>>();
  const signals = new Map<string, string>();
  const listeners = new Set<() => void>();
  let planned = new Set<string>();
  let view: SkillQueueView<A> = { answers: new Map(), busy: new Set() };

  const stored = Array.from({ length: storage.length }, (_, index) => storage.key(index));
  for (const key of stored) {
    if (key === null || !key.startsWith(`${name}:`)) continue;
    const entry = key.startsWith(prefix)
      ? Option.flatMap(decodeEntry(storage.getItem(key)), ({ signal, value }) =>
          Option.map(options.cache.decode(value), (decoded) => ({ signal, decoded })),
        )
      : Option.none();
    if (Option.isNone(entry)) {
      storage.removeItem(key);
      continue;
    }
    answers.set(key.slice(prefix.length), {
      result: AsyncResult.success(entry.value.decoded),
      signal: entry.value.signal,
    });
  }
  // Each key has its own entry, so two open tabs never write over each other's answers.
  const save = (key: string, { result, signal }: Answer<A>) => {
    if (result._tag !== "Success" || signal === undefined) return;
    try {
      storage.setItem(prefix + key, JSON.stringify({ signal, value: result.value }));
    } catch {
      // Storage is full or blocked: the answer still shows until the app closes.
    }
  };

  const machine = (key: string) => {
    const id = options.machineOf(key);
    const found: Machine = machines.get(id) ?? { inFlight: new Map(), queue: [] };
    machines.set(id, found);
    return found;
  };
  const enqueue = (key: string) => {
    const { queue } = machine(key);
    if (!queue.includes(key)) queue.push(key);
  };
  const outdated = (key: string) => {
    const answer = answers.get(key);
    const signal = signals.get(options.machineOf(key));
    return answer !== undefined && signal !== undefined && answer.signal !== signal;
  };
  const publish = () => {
    view = {
      answers: new Map([...answers].map(([key, { result }]) => [key, result])),
      busy: new Set(
        [...planned].filter((key) => {
          const { inFlight, queue } = machine(key);
          return inFlight.has(key) || queue.includes(key);
        }),
      ),
    };
    for (const listener of listeners) listener();
  };
  const pump = () => {
    for (const [id, { inFlight, queue }] of machines) {
      // A source asked again while out waits for its answer, so it is never asked twice at once.
      while (inFlight.size < options.cap) {
        const asking = queue.find((key) => !inFlight.has(key));
        if (asking === undefined) break;
        queue.splice(queue.indexOf(asking), 1);
        inFlight.set(asking, signals.get(id));
        let settled = false;
        const settle = (result: AsyncResult.AsyncResult<A, unknown>) => {
          if (settled) return;
          settled = true;
          clearTimeout(deadline);
          const signal = inFlight.get(asking);
          inFlight.delete(asking);
          const answer: Answer<A> = {
            result:
              result._tag === "Failure"
                ? AsyncResult.failureWithPrevious(result.cause, {
                    previous: Option.fromNullishOr(answers.get(asking)?.result),
                  })
                : result,
            signal,
          };
          answers.set(asking, answer);
          save(asking, answer);
          if (planned.has(asking) && outdated(asking)) enqueue(asking);
          pump();
          publish();
        };
        const deadline = setTimeout(
          () => settle(AsyncResult.fail(new Error("No answer in time."))),
          options.timeoutMs,
        );
        options.ask(asking).then(settle, (error: unknown) => settle(AsyncResult.fail(error)));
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
     * The sources the page shows. One it starts showing is asked unless it has a good answer
     * that is not outdated. A complete plan also forgets the sources it dropped on machines it
     * still reaches; a machine it does not reach keeps them for when it is back.
     */
    plan(keys: ReadonlyArray<string>, { complete = false } = {}) {
      const next = new Set(keys);
      for (const key of next) {
        // One still out brings its answer, so asking it again would ask twice.
        if (planned.has(key) || machine(key).inFlight.has(key)) continue;
        const answer = answers.get(key);
        if (
          answer === undefined ||
          Option.isNone(AsyncResult.value(answer.result)) ||
          outdated(key)
        ) {
          enqueue(key);
        }
      }
      for (const [id, found] of machines) {
        found.queue = found.queue.filter((key) => next.has(key));
        if (found.queue.length === 0 && found.inFlight.size === 0) machines.delete(id);
      }
      if (complete) {
        const reached = new Set([...next].map(options.machineOf));
        for (const key of answers.keys()) {
          if (next.has(key) || !reached.has(options.machineOf(key))) continue;
          answers.delete(key);
          storage.removeItem(prefix + key);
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
      // The first signal describes what answers asked before it were asked under.
      if (previous === undefined) {
        const found = machines.get(machineId);
        for (const [key, under] of found?.inFlight ?? []) {
          if (under === undefined) found!.inFlight.set(key, value);
        }
        for (const [key, answer] of answers) {
          if (options.machineOf(key) !== machineId || answer.signal !== undefined) continue;
          const adopted = { ...answer, signal: value };
          answers.set(key, adopted);
          save(key, adopted);
        }
      }
      for (const key of planned) {
        if (options.machineOf(key) !== machineId || machine(key).inFlight.has(key)) continue;
        if (outdated(key)) enqueue(key);
      }
      update();
    },
    /** Asks every planned source again, through the same cap. */
    refresh() {
      for (const key of planned) if (!machine(key).inFlight.has(key)) enqueue(key);
      update();
    },
  };
}
