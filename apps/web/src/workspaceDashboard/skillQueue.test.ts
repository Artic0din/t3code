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

// Keys are `<machine>/<source>`; each question waits until the test answers it.
function setup(storage = memoryStorage()) {
  const asked: string[] = [];
  const replies = new Map<string, (result: AsyncResult.AsyncResult<string, unknown>) => void>();
  const queue = createSkillQueue<string>({
    cap: 2,
    timeoutMs: 20_000,
    machineOf: (key) => key.split("/")[0]!,
    ask: (key) =>
      new Promise((resolve) => {
        asked.push(key);
        replies.set(key, resolve);
      }),
    cache: {
      storage,
      name: "skills",
      version: 2,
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
  return { queue, asked, answer, shown, storage };
}

// What a page leaves in storage after it answers every source under the signal "s1".
async function cached(keys: ReadonlyArray<string>) {
  const first = setup();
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

it("shows cached answers at once after a restart and asks none while the signal matches", async () => {
  const { queue, asked, shown } = setup(await cached(["a/1", "a/2"]));
  expect(shown("a/1")).toBe("a/1 cached");
  expect(shown("a/2")).toBe("a/2 cached");
  queue.plan(["a/1", "a/2"]);
  queue.signal("a", "s1");
  expect(asked).toEqual([]);
  expect(queue.read().busy.size).toBe(0);
  // Closing and reopening the page asks nothing either: no answer expires with time.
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

it("asks a source with no cached answer, and stores its answer under the signal that arrives later", async () => {
  const { queue, asked, answer, storage } = setup();
  queue.plan(["a/1"]);
  expect(asked).toEqual(["a/1"]);
  await answer("a/1");
  // Until the machine's signal is known the answer is not stored, so a restart asks again.
  expect(setup(storage).queue.read().answers.size).toBe(0);
  queue.signal("a", "s1");
  expect(asked).toEqual(["a/1"]);
  const restarted = setup(storage);
  restarted.queue.plan(["a/1"]);
  restarted.queue.signal("a", "s1");
  expect(restarted.asked).toEqual([]);
  expect(restarted.shown("a/1")).toBe("a/1");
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

it("refreshes every planned source through the cap, keeping the old rows until each answers", async () => {
  const { queue, asked, answer, shown } = setup(await cached(["a/1", "a/2", "a/3"]));
  queue.plan(["a/1", "a/2", "a/3"]);
  queue.signal("a", "s1");
  queue.refresh();
  expect(asked).toEqual(["a/1", "a/2"]);
  expect([...queue.read().busy]).toEqual(["a/1", "a/2", "a/3"]);
  expect(shown("a/3")).toBe("a/3 cached");
  // A second tap while they are out asks nothing twice.
  queue.refresh();
  await answer("a/1");
  await answer("a/2");
  expect(asked).toEqual(["a/1", "a/2", "a/3"]);
  await answer("a/3");
  expect(asked).toEqual(["a/1", "a/2", "a/3"]);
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

it("asks a failed source with no good answer again on reopening, and no other", async () => {
  vi.useFakeTimers();
  const { queue, asked, answer } = setup();
  queue.plan(["a/1", "a/2", "a/3"]);
  queue.signal("a", "s1");
  await answer("a/1", AsyncResult.fail(new Error("offline")));
  await answer("a/2");
  await vi.advanceTimersByTimeAsync(20_000);
  queue.plan([]);
  queue.plan(["a/1", "a/2", "a/3"]);
  // a/3 was asked when a/1 answered and ran out of time with nothing to keep.
  expect(asked).toEqual(["a/1", "a/2", "a/3", "a/1", "a/3"]);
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

it("drops stored entries of another version or shape on start", () => {
  const storage = memoryStorage({
    "skills:v1:a/1": JSON.stringify({ signal: "s1", value: "old shape" }),
    "skills:v2:a/2": JSON.stringify({ signal: "s1", value: 42 }),
    "skills:v2:a/3": "{",
    "skills:v2:a/4": JSON.stringify({ signal: "s1", value: "kept" }),
    "other:a/1": "untouched",
  });
  const { shown } = setup(storage);
  expect(shown("a/4")).toBe("kept");
  expect([...storage.items.keys()]).toEqual(["skills:v2:a/4", "other:a/1"]);
});
