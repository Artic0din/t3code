import { RunId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { project, shell, summary } from "./fixtures.test-support";
import { arrangeRecents, createListPrefs } from "./sidebarLists";

const home = project("home");
const row = (thread: ReturnType<typeof shell>) => ({ key: thread.id, title: thread.title, thread });
const threads = [
  row(shell("bravo", home)),
  row(shell("Alpha", home, { latestRunId: RunId.make("run"), status: "running" })),
  row(shell("charlie", home, { pendingRuntimeRequest: summary("ok", "command") })),
];
const drafts: { key: string; title: string; thread: ReturnType<typeof shell> | null }[] = [
  { key: "draft", title: "Banana", thread: null },
];
// Needs me lists these, so Recents leaves them out until it is asked for them.
const waiting = [
  row(shell("Delta", home, { pendingRuntimeRequest: summary("ask", "user_input") })),
];
const lists = { drafts, threads, waiting };
const titles = (list: readonly { readonly title: string }[]) => list.map(({ title }) => title);

it("keeps Recents by last activity, or sorts them and drafts by name", () => {
  expect(titles(arrangeRecents(lists, "activity", { text: "", status: "all" }))).toEqual([
    "Banana",
    "bravo",
    "Alpha",
    "charlie",
  ]);
  expect(titles(arrangeRecents(lists, "name", { text: "", status: "all" }))).toEqual([
    "Alpha",
    "Banana",
    "bravo",
    "charlie",
  ]);
});

it("filters Recents and drafts by title, and by whether they need me or are working", () => {
  expect(titles(arrangeRecents(lists, "activity", { text: " AR ", status: "all" }))).toEqual([
    "charlie",
  ]);
  expect(titles(arrangeRecents(lists, "activity", { text: "ban", status: "all" }))).toEqual([
    "Banana",
  ]);
  expect(titles(arrangeRecents(lists, "name", { text: "", status: "needs" }))).toEqual([
    "charlie",
    "Delta",
  ]);
  expect(titles(arrangeRecents(lists, "name", { text: "", status: "working" }))).toEqual(["Alpha"]);
  expect(arrangeRecents(lists, "name", { text: "bravo", status: "working" })).toEqual([]);
});

it("keeps each list's sort and filter on this machine after a restart", () => {
  const saved = new Map<string, string>();
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
  };
  const first = createListPrefs(storage);
  expect(first.read()).toEqual({
    sorts: { recents: "activity", spaces: "manual", groups: "manual" },
    filters: { recents: { text: "", status: "all" }, spaces: { text: "", status: "all" } },
  });
  first.sort("groups", "name");
  first.filter("spaces", { text: "bor", status: "needs" });
  const again = createListPrefs(storage);
  expect(again.read().sorts.groups).toBe("name");
  expect(again.read().filters.spaces).toEqual({ text: "bor", status: "needs" });

  saved.set([...saved.keys()][0]!, "{");
  expect(createListPrefs(storage).read()).toEqual(
    createListPrefs({ getItem: () => null, setItem: () => {} }).read(),
  );
});
