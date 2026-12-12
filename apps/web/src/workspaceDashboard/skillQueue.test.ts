import { AsyncResult } from "effect/reactivity";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { createSkillQueue } from "./skillQueue";

// Keys are `<machine>/<source>`; each question waits until the test answers it.
function setup() {
  const asked: string[] = [];
  const replies = new Map<string, (result: AsyncResult.AsyncResult<string, unknown>) => void>();
  const clock = { now: 0 };
  const queue = createSkillQueue<string>({
    cap: 2,
    staleMs: 1_000,
    timeoutMs: 20_000,
    machineOf: (key) => key.split("/")[0]!,
    now: () => clock.now,
    ask: (key) =>
      new Promise((resolve) => {
        asked.push(key);
        replies.set(key, resolve);
      }),
  });
  const answer = async (
    key: string,
    result: AsyncResult.AsyncResult<string, unknown> = AsyncResult.success(key),
  ) => {
    replies.get(key)!(result);
    await Promise.resolve();
    await Promise.resolve();
  };
  return { queue, asked, answer, clock };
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

it("asks again on reopening for a failed or stale answer, not a fresh one", async () => {
  const { queue, asked, answer, clock } = setup();
  queue.plan(["a/1", "a/2"]);
  await answer("a/1", AsyncResult.fail(new Error("offline")));
  await answer("a/2");
  queue.plan([]);
  queue.plan(["a/1", "a/2"]);
  expect(asked).toEqual(["a/1", "a/2", "a/1"]);
  await answer("a/1");
  queue.plan([]);
  clock.now = 1_000;
  queue.plan(["a/1", "a/2"]);
  expect(asked).toEqual(["a/1", "a/2", "a/1", "a/1", "a/2"]);
});

it("counts a refresh that keeps its old answer as loading until it answers", async () => {
  const { queue, asked, answer } = setup();
  queue.plan(["a/1", "a/2", "a/3"]);
  await answer("a/1");
  await answer("a/2");
  await answer("a/3");
  expect(queue.read().busy.size).toBe(0);
  queue.signal("a", "settings v1");
  expect(asked).toHaveLength(3);
  // What the answers depend on changed: each is asked again, two at a time.
  queue.signal("a", "settings v2");
  expect(asked).toEqual(["a/1", "a/2", "a/3", "a/1", "a/2"]);
  expect([...queue.read().busy]).toEqual(["a/1", "a/2", "a/3"]);
  expect(queue.read().answers.get("a/3")).toMatchObject({ _tag: "Success", value: "a/3" });
  await answer("a/1");
  expect(asked.at(-1)).toBe("a/3");
});

it("frees the slot of a question unanswered after its deadline, and asks it again on reopening", async () => {
  vi.useFakeTimers();
  const { queue, asked, answer } = setup();
  queue.plan(["a/1", "a/2", "a/3"]);
  expect(asked).toEqual(["a/1", "a/2"]);
  await answer("a/2");
  expect(asked).toEqual(["a/1", "a/2", "a/3"]);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(queue.read().answers.get("a/1")?._tag).toBe("Failure");
  // A late answer to a question past its deadline changes nothing.
  await answer("a/1");
  expect(queue.read().answers.get("a/1")?._tag).toBe("Failure");
  queue.plan([]);
  queue.plan(["a/1", "a/2", "a/3"]);
  // a/3 was asked at the same moment, so it ran out of time too.
  expect(asked.slice(3)).toEqual(["a/1", "a/3"]);
});

it("keeps a settings change for the next opening when the page closes first", async () => {
  const { queue, asked, answer } = setup();
  queue.plan(["a/1", "a/2", "a/3"]);
  await answer("a/1");
  await answer("a/2");
  await answer("a/3");
  queue.signal("a", "settings v1");
  queue.signal("a", "settings v2");
  expect(asked).toEqual(["a/1", "a/2", "a/3", "a/1", "a/2"]);
  // Closed before a/3 was asked again: its fresh-looking answer is still stale.
  queue.plan([]);
  await answer("a/1");
  await answer("a/2");
  queue.plan(["a/1", "a/2", "a/3"]);
  expect(asked).toEqual(["a/1", "a/2", "a/3", "a/1", "a/2", "a/3"]);
});

it("drops answers for sources the page stopped showing once it closes", async () => {
  const { queue, answer } = setup();
  queue.plan(["a/1", "a/2"]);
  await answer("a/1");
  await answer("a/2");
  queue.plan(["a/1"]);
  expect(queue.read().answers.has("a/2")).toBe(true);
  queue.plan([]);
  expect([...queue.read().answers.keys()]).toEqual(["a/1"]);
});
