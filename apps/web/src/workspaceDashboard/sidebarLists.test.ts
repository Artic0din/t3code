import { RunId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { project, shell, summary } from "./fixtures.test-support";
import { arrangeRecents } from "./sidebarLists";

const home = project("home");
const threads = [
  shell("bravo", home),
  shell("Alpha", home, { latestRunId: RunId.make("run"), status: "running" }),
  shell("charlie", home, { pendingRuntimeRequest: summary("ok", "command") }),
];
const titles = (list: readonly { readonly title: string }[]) => list.map(({ title }) => title);

it("keeps Recents by last activity, or sorts them by name", () => {
  expect(titles(arrangeRecents(threads, "activity", { text: "", status: "all" }))).toEqual([
    "bravo",
    "Alpha",
    "charlie",
  ]);
  expect(titles(arrangeRecents(threads, "name", { text: "", status: "all" }))).toEqual([
    "Alpha",
    "bravo",
    "charlie",
  ]);
});

it("filters Recents by title, and by whether they need me or are working", () => {
  expect(titles(arrangeRecents(threads, "activity", { text: " AR ", status: "all" }))).toEqual([
    "charlie",
  ]);
  expect(titles(arrangeRecents(threads, "name", { text: "", status: "needs" }))).toEqual([
    "charlie",
  ]);
  expect(titles(arrangeRecents(threads, "name", { text: "", status: "working" }))).toEqual([
    "Alpha",
  ]);
  expect(arrangeRecents(threads, "name", { text: "bravo", status: "working" })).toEqual([]);
});
