import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { createSkillQueue } from "./skillQueue";

function memoryStorage(entries: Record<string, string> = {}) {
  const items = new Map(Object.entries(entries));
  return {
    items,
    get length() {
      return items.size;
    },
    key: (index: number) => [...items.keys()][index] ?? null,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

const HOUR = 60 * 60_000;

// Keys are `<machine>/<source>`; each question waits until the test answers it.
function setup(
  storage: ReturnType<typeof memoryStorage> = memoryStorage(),
  { budget = 1_000_000 } = {},
) {
  // Each question asked, with " fresh" when it asks past the machine's cache.
  const asked: string[] = [];
  const replies = new Map<string, (result: AsyncResult.AsyncResult<string, unknown>) => void>();
  // What each source's latest question was told about its deadline.
  const deadlines = new Map<string, AbortSignal>();
  const queue = createSkillQueue<string>({
    cap: 2,
    timeoutMs: 20_000,
    maxAgeMs: HOUR,
    machineOf: (key) => {
      const [machine, source] = key.split("/");
      if (source === undefined) throw new Error(`Not a source: ${key}`);
      return machine!;
    },
    ask: (key, fresh, deadline) =>
      new Promise((resolve) => {
        asked.push(fresh ? `${key} fresh` : key);
        replies.set(key, resolve);
        deadlines.set(key, deadline);
      }),
    cache: {
      storage: () => storage,
      name: "skills",
      version: 2,
      budget,
      decode: (value) => (typeof value === "string" ? Option.some(value) : Option.none()),
    },
  });
  const answer = async (
    key: string,
    result: AsyncResult.AsyncResult<string, unknown> = AsyncResult.success(key),
  ) => {
    replies.get(key)!(result);
    await Promise.resolve();
    await Promise.resolve();
  };
  /** The value the page shows for a source: its answer, or the good one a failure kept. */
  const shown = (key: string) =>
    Option.getOrUndefined(
      AsyncResult.value(queue.read().answers.get(key) ?? AsyncResult.initial()),
    );
  return { queue, asked, answer, shown, storage, deadlines };
}

// What a page leaves in storage after it answers every source under the signal "s1".
async function cached(keys: ReadonlyArray<string>, storage = memoryStorage()) {
  const first = setup(storage);
  first.queue.plan(keys);
  for (const machine of new Set(keys.map((key) => key.split("/")[0]!))) {
    first.queue.signal(machine, "s1");
  }
  for (const key of keys) await first.answer(key, AsyncResult.success(`${key} cached`));
  return first.storage;
}

afterEach(() => {
  vi.useRealTimers();
});

it("keeps two questions per machine in flight when the planned sources change", async () => {
  const { queue, asked, answer } = setup();
  queue.plan(["a/1", "a/2", "a/3", "a/4", "b/1"]);
  queue.signal("a", "s1");
  queue.signal("b", "s1");
  expect(asked).toEqual(["a/1", "a/2", "b/1"]);
  // a/1 leaves the plan while asked: it still counts until it answers. a/3 leaves the queue.
  queue.plan(["a/2", "a/4", "a/5", "b/1"]);
  expect(asked).toEqual(["a/1", "a/2", "b/1"]);
  await answer("a/1");
  expect(asked).toEqual(["a/1", "a/2", "b/1", "a/4"]);
  await answer("a/2");
  expect(asked).toEqual(["a/1", "a/2", "b/1", "a/4", "a/5"]);
  expect(queue.read().answers.has("a/3")).toBe(false);
});

it("asks nothing on a machine until its signal is known, and stores each answer under it", async () => {
  const { queue, asked, answer, storage } = setup();
  queue.plan(["a/1"]);
  // The source waits its turn, so the page shows it as loading.
  expect(asked).toEqual([]);
  expect([...queue.read().busy]).toEqual(["a/1"]);
  queue.signal("a", "s1");
  expect(asked).toEqual(["a/1"]);
  await answer("a/1");
  const restarted = setup(storage);
  restarted.queue.plan(["a/1"]);
  restarted.queue.signal("a", "s1");
  expect(restarted.asked).toEqual([]);
  expect(restarted.shown("a/1")).toBe("a/1");
});

it("shows cached answers at once after a restart and asks none while the signal matches", async () => {
  const { queue, asked, shown } = setup(await cached(["a/1", "a/2"]));
  expect(shown("a/1")).toBe("a/1 cached");
  expect(shown("a/2")).toBe("a/2 cached");
  queue.plan(["a/1", "a/2"]);
  queue.signal("a", "s1");
  expect(asked).toEqual([]);
  expect(queue.read().busy.size).toBe(0);
  // Closing and reopening the page asks nothing either while the answers are young.
  queue.plan([]);
  queue.plan(["a/1", "a/2"]);
  expect(asked).toEqual([]);
});

it("asks a cached source again when its machine's signal differs from the one it was asked under", async () => {
  const storage = await cached(["a/1", "a/2", "a/3", "b/1"]);
  const { queue, asked, answer, shown } = setup(storage);
  queue.plan(["a/1", "a/2", "a/3", "b/1"]);
  // The page can learn the signals after it plans; nothing is asked before then.
  expect(asked).toEqual([]);
  queue.signal("b", "s1");
  queue.signal("a", "s2");
  expect(asked).toEqual(["a/1", "a/2"]);
  expect([...queue.read().busy]).toEqual(["a/1", "a/2", "a/3"]);
  // The cached rows stay while their sources are asked again.
  expect(shown("a/3")).toBe("a/3 cached");
  await answer("a/1");
  expect(asked).toEqual(["a/1", "a/2", "a/3"]);
  expect(shown("a/1")).toBe("a/1");
  // A restart now trusts a/1's new answer under s2 and asks only the two still out.
  const restarted = setup(storage);
  restarted.queue.plan(["a/1", "a/2", "a/3", "b/1"]);
  restarted.queue.signal("a", "s2");
  restarted.queue.signal("b", "s1");
  expect(restarted.asked).toEqual(["a/2", "a/3"]);
});

it("fails a machine's waiting sources when its signal does not come in time, and asks them once it does", async () => {
  vi.useFakeTimers();
  const { queue, asked, answer, shown } = setup(await cached(["a/1"]));
  queue.plan(["a/1", "a/2"]);
  queue.refresh();
  await vi.advanceTimersByTimeAsync(19_999);
  expect([...queue.read().busy]).toEqual(["a/1", "a/2"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(asked).toEqual([]);
  expect(queue.read().busy.size).toBe(0);
  for (const key of ["a/1", "a/2"]) expect(queue.read().answers.get(key)?._tag).toBe("Failure");
  expect(shown("a/1")).toBe("a/1 cached");
  // Refresh waits for the signal again, as long.
  queue.refresh();
  expect([...queue.read().busy]).toEqual(["a/1", "a/2"]);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(asked).toEqual([]);
  expect(queue.read().busy.size).toBe(0);
  // They kept their turn, and the tap that queued them.
  queue.signal("a", "s1");
  expect(asked).toEqual(["a/2 fresh", "a/1 fresh"]);
  await answer("a/1");
  await answer("a/2");
  expect(shown("a/2")).toBe("a/2");
  expect(queue.read().answers.get("a/1")?._tag).toBe("Success");
});

it("asks again after an answer that was asked before the latest signal change", async () => {
  const { queue, asked, answer } = setup();
  queue.plan(["a/1"]);
  queue.signal("a", "s1");
  // The machine's skills change while a/1 is out: its answer may predate the change.
  queue.signal("a", "s2");
  expect(asked).toEqual(["a/1"]);
  await answer("a/1");
  expect(asked).toEqual(["a/1", "a/1"]);
  await answer("a/1");
  queue.signal("a", "s2");
  expect(asked).toEqual(["a/1", "a/1"]);
});

it("asks a good answer older than the maximum age again when the page shows it, keeping its row", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const storage = await cached(["a/1", "a/2"]);
  vi.setSystemTime(HOUR - 1);
  const young = setup(storage);
  young.queue.plan(["a/1", "a/2"]);
  young.queue.signal("a", "s1");
  expect(young.asked).toEqual([]);
  // The same session reopens the page an hour after the answers were asked.
  young.queue.plan([]);
  vi.setSystemTime(HOUR);
  young.queue.plan(["a/1", "a/2"]);
  expect(young.asked).toEqual(["a/1", "a/2"]);
  expect(young.shown("a/1")).toBe("a/1 cached");
  await young.answer("a/1");
  // A restart counts the age from when the new answer was asked.
  vi.setSystemTime(2 * HOUR - 1);
  const restarted = setup(storage);
  restarted.queue.plan(["a/1", "a/2"]);
  restarted.queue.signal("a", "s1");
  expect(restarted.asked).toEqual(["a/2"]);
});

it("refreshes every planned source past the machine's cache through the cap, once each", async () => {
  const { queue, asked, answer, shown } = setup(await cached(["a/1", "a/2", "a/3", "a/4"]));
  queue.plan(["a/1", "a/2", "a/3", "a/4"]);
  queue.signal("a", "s2");
  expect(asked).toEqual(["a/1", "a/2"]);
  // Tapped while two ordinary questions are out: those two are asked again, fresh, once they land.
  queue.refresh();
  queue.refresh();
  expect([...queue.read().busy]).toEqual(["a/1", "a/2", "a/3", "a/4"]);
  expect(shown("a/3")).toBe("a/3 cached");
  await answer("a/1");
  await answer("a/2");
  expect(asked).toEqual(["a/1", "a/2", "a/3 fresh", "a/4 fresh"]);
  // A tap while fresh questions are out asks nothing twice.
  queue.refresh();
  await answer("a/3");
  await answer("a/4");
  expect(asked).toEqual(["a/1", "a/2", "a/3 fresh", "a/4 fresh", "a/1 fresh", "a/2 fresh"]);
  await answer("a/1");
  await answer("a/2");
  expect(asked).toHaveLength(6);
  expect(queue.read().busy.size).toBe(0);
  expect(shown("a/3")).toBe("a/3");
});

it("keeps the cached answer when a refresh fails or runs out of time, and marks it failed", async () => {
  vi.useFakeTimers();
  const storage = await cached(["a/1", "a/2"]);
  const { queue, answer, shown } = setup(storage);
  queue.plan(["a/1", "a/2"]);
  queue.signal("a", "s1");
  queue.refresh();
  await answer("a/1", AsyncResult.fail(new Error("offline")));
  await vi.advanceTimersByTimeAsync(20_000);
  for (const key of ["a/1", "a/2"]) {
    expect(queue.read().answers.get(key)?._tag).toBe("Failure");
    expect(shown(key)).toBe(`${key} cached`);
  }
  // A late answer to a question past its deadline changes nothing.
  await answer("a/2");
  expect(shown("a/2")).toBe("a/2 cached");
  const restarted = setup(storage);
  expect(restarted.shown("a/1")).toBe("a/1 cached");
  expect(restarted.queue.read().answers.get("a/1")?._tag).toBe("Success");
});

it("asks a failed source again on reopening, never in a loop, and no other", async () => {
  vi.useFakeTimers();
  const { queue, asked, answer } = setup();
  queue.plan(["a/1", "a/2", "a/3"]);
  queue.signal("a", "s1");
  await answer("a/1", AsyncResult.fail(new Error("offline")));
  await answer("a/2");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(asked).toEqual(["a/1", "a/2", "a/3"]);
  queue.plan([]);
  queue.plan(["a/1", "a/2", "a/3"]);
  // a/3 was asked when a/1 answered and ran out of time with nothing to keep. It is still out,
  // so it is asked again once its answer is in.
  expect(asked).toEqual(["a/1", "a/2", "a/3", "a/1"]);
  await answer("a/3");
  expect(asked).toEqual(["a/1", "a/2", "a/3", "a/1", "a/3"]);
});

it("fails a question at its deadline and tells it to stop, keeping its slot until it answers", async () => {
  vi.useFakeTimers();
  const { queue, asked, answer, deadlines } = setup();
  queue.plan(["a/1", "a/2", "a/3"]);
  queue.signal("a", "s1");
  expect(asked).toEqual(["a/1", "a/2"]);
  await vi.advanceTimersByTimeAsync(19_999);
  expect(deadlines.get("a/1")?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  for (const key of ["a/1", "a/2"]) {
    expect(queue.read().answers.get(key)?._tag).toBe("Failure");
    expect(deadlines.get(key)?.aborted).toBe(true);
  }
  // Both are still out on the machine, so a/3 waits its turn. It has waited as long, so it
  // shows as failed too.
  expect(asked).toEqual(["a/1", "a/2"]);
  expect(queue.read().busy.size).toBe(0);
  expect(queue.read().answers.get("a/3")?._tag).toBe("Failure");
  // Refresh asks the two again, each only after its own late answer is in.
  queue.refresh();
  expect(asked).toEqual(["a/1", "a/2"]);
  expect([...queue.read().busy]).toEqual(["a/1", "a/2", "a/3"]);
  await answer("a/1", AsyncResult.success("a/1 late"));
  expect(asked).toEqual(["a/1", "a/2", "a/3 fresh"]);
  // A late answer is not kept.
  expect(queue.read().answers.get("a/1")?._tag).toBe("Failure");
  await answer("a/2");
  expect(asked).toEqual(["a/1", "a/2", "a/3 fresh", "a/1 fresh"]);
  await answer("a/3");
  expect(asked).toEqual(["a/1", "a/2", "a/3 fresh", "a/1 fresh", "a/2 fresh"]);
});

it("stops loading a refresh waiting behind two late questions at its deadline, and asks it once one answers", async () => {
  vi.useFakeTimers();
  const { queue, asked, answer, shown } = setup(await cached(["a/1", "a/2", "a/3"]));
  queue.plan(["a/1", "a/2", "a/3"]);
  queue.signal("a", "s1");
  queue.refresh();
  expect(asked).toEqual(["a/1 fresh", "a/2 fresh"]);
  await vi.advanceTimersByTimeAsync(19_999);
  expect([...queue.read().busy]).toEqual(["a/1", "a/2", "a/3"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(queue.read().busy.size).toBe(0);
  expect(queue.read().answers.get("a/3")?._tag).toBe("Failure");
  expect(shown("a/3")).toBe("a/3 cached");
  // The two late questions keep their slots however long they take, and nothing loads meanwhile.
  await vi.advanceTimersByTimeAsync(20 * 60_000);
  expect(asked).toEqual(["a/1 fresh", "a/2 fresh"]);
  expect(queue.read().busy.size).toBe(0);
  // Another tap gives each a new deadline.
  queue.refresh();
  expect([...queue.read().busy]).toEqual(["a/1", "a/2", "a/3"]);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(queue.read().busy.size).toBe(0);
  // A late answer frees a slot: a/3 waited longest, so it is asked first, and recovers.
  await answer("a/1");
  expect(asked).toEqual(["a/1 fresh", "a/2 fresh", "a/3 fresh"]);
  expect([...queue.read().busy]).toEqual(["a/3"]);
  await answer("a/3");
  expect(queue.read().answers.get("a/3")?._tag).toBe("Success");
  expect(shown("a/3")).toBe("a/3");
  expect(asked).toEqual(["a/1 fresh", "a/2 fresh", "a/3 fresh", "a/1 fresh"]);
});

it("keeps a cached answer's signal when asking it under a new one fails, so it is asked again", async () => {
  const storage = await cached(["a/1"]);
  const { queue, asked, answer, shown } = setup(storage);
  queue.plan(["a/1"]);
  queue.signal("a", "s2");
  await answer("a/1", AsyncResult.fail(new Error("offline")));
  // The failure is shown with the old rows, and not asked again at once.
  expect(asked).toEqual(["a/1"]);
  expect(shown("a/1")).toBe("a/1 cached");
  queue.plan([]);
  queue.plan(["a/1"]);
  expect(asked).toEqual(["a/1", "a/1"]);
  const restarted = setup(storage);
  restarted.queue.plan(["a/1"]);
  restarted.queue.signal("a", "s2");
  expect(restarted.asked).toEqual(["a/1"]);
});

it("keeps a signal change for the next opening when the page closes first", async () => {
  const { queue, asked, answer } = setup();
  queue.plan(["a/1", "a/2", "a/3"]);
  queue.signal("a", "s1");
  await answer("a/1");
  await answer("a/2");
  await answer("a/3");
  queue.signal("a", "s2");
  expect(asked).toEqual(["a/1", "a/2", "a/3", "a/1", "a/2"]);
  // Closed before a/3 was asked again: its answer is still from s1.
  queue.plan([]);
  await answer("a/1");
  await answer("a/2");
  queue.plan(["a/1", "a/2", "a/3"]);
  expect(asked).toEqual(["a/1", "a/2", "a/3", "a/1", "a/2", "a/3"]);
});

it("drops cached sources a complete plan no longer shows, keeping machines it does not reach", async () => {
  const storage = await cached(["a/1", "a/2", "b/1"]);
  const { queue } = setup(storage);
  // A plan still filling in, or the page closing, drops nothing.
  queue.plan(["a/1"]);
  queue.plan([]);
  expect([...queue.read().answers.keys()]).toEqual(["a/1", "a/2", "b/1"]);
  // b is offline, so its Spaces are not planned but stay cached for its return.
  queue.plan(["a/1"], { complete: true });
  expect([...queue.read().answers.keys()]).toEqual(["a/1", "b/1"]);
  expect([...setup(storage).queue.read().answers.keys()]).toEqual(["a/1", "b/1"]);
});

it("discards the reply to a question whose source a complete plan dropped while it was out", async () => {
  const { queue, asked, answer, storage } = setup();
  queue.plan(["a/1", "a/2", "a/3"]);
  queue.signal("a", "s1");
  queue.plan(["a/3"], { complete: true });
  await answer("a/1");
  expect(queue.read().answers.has("a/1")).toBe(false);
  expect(setup(storage).queue.read().answers.has("a/1")).toBe(false);
  // Back in the plan before its reply lands, a/2 is asked again rather than trusting it.
  queue.plan(["a/2", "a/3"], { complete: true });
  await answer("a/2");
  expect(asked).toEqual(["a/1", "a/2", "a/3", "a/2"]);
  expect(queue.read().answers.has("a/2")).toBe(false);
});

it("drops stored entries of another version, shape or source on start", () => {
  const storage = memoryStorage({
    "skills:v1:a/1": JSON.stringify({ signal: "s1", checkedAt: 0, value: "old version" }),
    "skills:v2:a/2": JSON.stringify({ signal: "s1", checkedAt: 0, value: 42 }),
    "skills:v2:a/3": "{",
    "skills:v2:a/4": JSON.stringify({ signal: "s1", value: "no time" }),
    "skills:v2:nowhere": JSON.stringify({ signal: "s1", checkedAt: 0, value: "no machine" }),
    "skills:v2:a/5": JSON.stringify({ signal: "s1", checkedAt: 0, value: "kept" }),
    "other:a/1": "untouched",
  });
  const { queue, shown } = setup(storage);
  expect(shown("a/5")).toBe("kept");
  expect([...storage.items.keys()]).toEqual(["skills:v2:a/5", "other:a/1"]);
  queue.plan(["a/5"], { complete: true });
  queue.signal("a", "s1");
  expect([...queue.read().answers.keys()]).toEqual(["a/5"]);
});

it("keeps the newest stored answers within the budget", async () => {
  vi.useFakeTimers();
  const storage = memoryStorage();
  for (const [index, key] of ["a/1", "a/2", "a/3"].entries()) {
    vi.setSystemTime(index);
    await cached([key], storage);
  }
  const size = (key: string) =>
    `skills:v2:${key}`.length + storage.items.get(`skills:v2:${key}`)!.length;
  const budget = size("a/2") + size("a/3");
  setup(storage, { budget });
  expect([...storage.items.keys()]).toEqual(["skills:v2:a/2", "skills:v2:a/3"]);
  // A new answer past the budget drops the oldest one stored.
  vi.setSystemTime(3);
  const { queue, answer } = setup(storage, { budget });
  queue.plan(["a/4"]);
  queue.signal("a", "s1");
  await answer("a/4", AsyncResult.success("a/4 cached"));
  expect([...storage.items.keys()]).toEqual(["skills:v2:a/3", "skills:v2:a/4"]);
});

it("stores no answer larger than the budget, keeping the smaller ones", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const storage = await cached(["a/1", "a/2"]);
  const size = (key: string) =>
    `skills:v2:${key}`.length + storage.items.get(`skills:v2:${key}`)!.length;
  const budget = size("a/1") + size("a/2");
  vi.setSystemTime(1);
  const { queue, answer, shown } = setup(storage, { budget });
  queue.plan(["a/3"]);
  queue.signal("a", "s1");
  await answer("a/3", AsyncResult.success("x".repeat(budget)));
  expect(shown("a/3")).toBe("x".repeat(budget));
  expect([...storage.items.keys()]).toEqual(["skills:v2:a/1", "skills:v2:a/2"]);
});

it("keeps a newer answer another tab stored when an older reply lands", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const storage = memoryStorage();
  const older = setup(storage);
  older.queue.plan(["a/1"]);
  older.queue.signal("a", "s1");
  vi.setSystemTime(1);
  const newer = setup(storage);
  newer.queue.plan(["a/1"]);
  newer.queue.signal("a", "s1");
  await newer.answer("a/1", AsyncResult.success("asked later"));
  await older.answer("a/1", AsyncResult.success("asked first"));
  expect(older.asked).toEqual(["a/1"]);
  expect(newer.asked).toEqual(["a/1"]);
  expect(setup(storage).shown("a/1")).toBe("asked later");
});

it("removes a source's older stored answer when its new one cannot be stored", async () => {
  const storage = await cached(["a/1"]);
  const { queue, asked, answer } = setup(storage);
  queue.plan(["a/1"]);
  queue.signal("a", "s1");
  storage.setItem = () => {
    throw new DOMException("Storage is full", "QuotaExceededError");
  };
  queue.refresh();
  await answer("a/1", AsyncResult.success("a/1 new"));
  expect(asked).toEqual(["a/1 fresh"]);
  expect(storage.items.has("skills:v2:a/1")).toBe(false);
});

it("works without stored answers when storage is blocked", async () => {
  const blocked = () => {
    throw new DOMException("The operation is insecure.", "SecurityError");
  };
  const storage = memoryStorage();
  Object.defineProperty(storage, "length", { get: blocked });
  storage.key = blocked;
  storage.getItem = blocked;
  storage.setItem = blocked;
  storage.removeItem = blocked;
  const { queue, asked, answer, shown } = setup(storage);
  queue.plan(["a/1", "a/2"]);
  queue.signal("a", "s1");
  await answer("a/1");
  queue.plan(["a/2"], { complete: true });
  expect(asked).toEqual(["a/1", "a/2"]);
  expect(shown("a/1")).toBeUndefined();
  await answer("a/2");
  expect(shown("a/2")).toBe("a/2");
});
