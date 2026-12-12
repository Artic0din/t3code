import { AsyncResult } from "effect/reactivity";

export interface SkillQueueView<A> {
  /** Each source's last answer, kept after the page closes. */
  readonly answers: ReadonlyMap<string, AsyncResult.AsyncResult<A, unknown>>;
  /** Planned sources waiting their turn or being asked. */
  readonly busy: ReadonlySet<string>;
}

/**
 * Asks each machine at most `cap` questions at a time, in order. It outlives the page, so a
 * question still out when its source leaves the plan counts until it answers.
 */
export function createSkillQueue<A>(options: {
  readonly cap: number;
  /** An answer this old is asked again when the page shows its source again. */
  readonly staleMs: number;
  /** A question unanswered this long fails, freeing its machine's slot. */
  readonly timeoutMs: number;
  readonly machineOf: (key: string) => string;
  readonly ask: (key: string) => Promise<AsyncResult.AsyncResult<A, unknown>>;
  readonly now: () => number;
}) {
  const machines = new Map<string, { readonly inFlight: Set<string>; queue: string[] }>();
  const answers = new Map<
    string,
    { readonly result: AsyncResult.AsyncResult<A, unknown>; readonly at: number }
  >();
  const signals = new Map<string, string>();
  // Answered before their machine's settings or skills last changed, and not asked since.
  const stale = new Set<string>();
  const listeners = new Set<() => void>();
  let planned = new Set<string>();
  let view: SkillQueueView<A> = { answers: new Map(), busy: new Set() };

  const machine = (key: string) => {
    const id = options.machineOf(key);
    const found = machines.get(id) ?? { inFlight: new Set<string>(), queue: [] };
    machines.set(id, found);
    return found;
  };
  const enqueue = (key: string) => {
    const { queue } = machine(key);
    if (!queue.includes(key)) queue.push(key);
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
    for (const { inFlight, queue } of machines.values()) {
      // A source asked again while out waits for its answer, so it is never asked twice at once.
      while (inFlight.size < options.cap) {
        const asking = queue.find((key) => !inFlight.has(key));
        if (asking === undefined) break;
        queue.splice(queue.indexOf(asking), 1);
        inFlight.add(asking);
        stale.delete(asking);
        let settled = false;
        const settle = (result: AsyncResult.AsyncResult<A, unknown>) => {
          if (settled) return;
          settled = true;
          clearTimeout(deadline);
          answers.set(asking, { result, at: options.now() });
          inFlight.delete(asking);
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

  return {
    read: () => view,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** The sources the page shows. One it starts showing is asked unless its answer is fresh. */
    plan(keys: ReadonlyArray<string>) {
      const next = new Set(keys);
      if (next.size === planned.size && [...next].every((key) => planned.has(key))) return;
      for (const key of next) {
        if (planned.has(key)) continue;
        const answered = answers.get(key);
        // One still out brings its answer, so asking it again would ask twice.
        if (machine(key).inFlight.has(key)) continue;
        if (
          answered === undefined ||
          stale.has(key) ||
          answered.result._tag === "Failure" ||
          options.now() - answered.at >= options.staleMs
        ) {
          enqueue(key);
        }
      }
      for (const [id, found] of machines) {
        found.queue = found.queue.filter((key) => next.has(key));
        if (found.queue.length === 0 && found.inFlight.size === 0) machines.delete(id);
      }
      // Only the sources shown now or just before keep their answers.
      for (const key of [...answers.keys(), ...stale]) {
        if (planned.has(key) || next.has(key)) continue;
        answers.delete(key);
        stale.delete(key);
      }
      planned = next;
      update();
    },
    /** What a machine's answers depend on; a change asks its planned sources again. */
    signal(machineId: string, value: string) {
      const previous = signals.get(machineId);
      signals.set(machineId, value);
      if (previous === undefined || previous === value) return;
      const known = [...answers.keys(), ...planned, ...(machines.get(machineId)?.inFlight ?? [])];
      for (const key of new Set(known)) {
        if (options.machineOf(key) !== machineId) continue;
        stale.add(key);
        if (planned.has(key)) enqueue(key);
      }
      update();
    },
  };
}
