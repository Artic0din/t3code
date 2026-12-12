import { expect, it } from "vite-plus/test";

import { local, project, remote } from "./fixtures.test-support";
import { filterSpaces, groupSpaces, spaceNames } from "./groupSpaces";
import { deriveWorkspace, type Space } from "./model";

const shared = (id: string, environmentId = local) => ({
  ...project(id, environmentId),
  repositoryIdentity: {
    canonicalKey: "example.com/owner/shared",
    locator: { source: "git-remote" as const, remoteName: "origin", remoteUrl: "x" },
  },
});
const spacesOf = (...projects: ReturnType<typeof project>[]) =>
  deriveWorkspace(projects, [], 0).spaces;

it("files one repository under one name on every machine", () => {
  const [here] = spacesOf(shared("mine"), shared("theirs", remote));
  const [there] = spacesOf(shared("theirs", remote));
  expect(spaceNames(here!)[0]).toBe("example.com/owner/shared");
  expect(spaceNames(there!)[0]).toBe(spaceNames(here!)[0]);
  const group = { id: "g", name: "Anything", spaces: [spaceNames(there!)[0]] };
  expect(groupSpaces([here!], [group])[1]?.spaces).toEqual([here]);
});

it("keeps a Space in its group once its repository becomes known", () => {
  const [plain] = spacesOf(project("mine"));
  const [known] = spacesOf(shared("mine"));
  const group = { id: "g", name: "Anything", spaces: [spaceNames(plain!)[0]] };
  expect(groupSpaces([known!], [group])[1]?.spaces).toEqual([known]);
});

it("lists every Space once, in the owner's group order, pinned ones first", () => {
  const [a, b, c] = ["a", "b", "c"].map((id) => spacesOf(project(id))[0]!);
  const pinned = { ...c!, pinned: true };
  const groups = [
    { id: "two", name: "Two", spaces: [spaceNames(b!)[0], spaceNames(c!)[0]] },
    { id: "one", name: "One", spaces: [spaceNames(b!)[0]] },
  ];
  expect(
    groupSpaces([a!, b!, pinned], groups).map(({ group, spaces }) => [
      group?.name ?? null,
      spaces.map((space) => space.project.id),
    ]),
  ).toEqual([
    [null, ["a"]],
    ["Two", ["c", "b"]],
    ["One", []],
  ]);
});

const space = (id: string, updatedAt: string, more: Partial<Space> = {}) => ({
  ...spacesOf(project(id, local, id.toUpperCase()))[0]!,
  updatedAt,
  ...more,
});
const shown = (lists: ReturnType<typeof groupSpaces>) =>
  lists.map(({ group, spaces }) => [group?.name ?? null, ...spaces.map((s) => s.project.title)]);

it("orders Spaces and groups by hand, by name or by last activity, pinned Spaces first", () => {
  const [b, c, a, d] = [
    space("b", "2026-01-04"),
    space("c", "2026-01-02"),
    space("a", "2026-01-01"),
    space("d", "2026-01-03", { pinned: true }),
  ];
  const groups = [
    { id: "z", name: "Zinnia", spaces: ["c", "a", "d"].map((id) => `${local}:${id}`) },
    { id: "m", name: "Mint", spaces: [`${local}:b`] },
    { id: "e", name: "Empty", spaces: [] },
  ];
  const all = [a, b, c, d];
  expect(shown(groupSpaces(all, groups))).toEqual([
    [null],
    ["Zinnia", "D", "C", "A"],
    ["Mint", "B"],
    ["Empty"],
  ]);
  expect(shown(groupSpaces(all, groups, { spaces: "name", groups: "name" }))).toEqual([
    [null],
    ["Empty"],
    ["Mint", "B"],
    ["Zinnia", "D", "A", "C"],
  ]);
  expect(shown(groupSpaces(all, groups, { spaces: "activity", groups: "activity" }))).toEqual([
    [null],
    ["Mint", "B"],
    ["Zinnia", "D", "C", "A"],
    ["Empty"],
  ]);
  expect(shown(groupSpaces(all, [], { spaces: "name", groups: "manual" }))).toEqual([
    [null, "D", "A", "B", "C"],
  ]);
});

it("filters Spaces by name, their group's name, and whether they need me or are working", () => {
  const spaces = [
    space("atlas", "2026-01-01", { workingCount: 2 }),
    space("borealis", "2026-01-01"),
    space("comet", "2026-01-01", { waiting: [{} as Space["waiting"][number]] }),
  ];
  const groups = [
    { id: "s", name: "Stars", spaces: [`${local}:borealis`, `${local}:comet`] },
    { id: "e", name: "Empty", spaces: [] },
  ];
  const lists = groupSpaces(spaces, groups);
  expect(shown(filterSpaces(lists, { text: "", status: "all" }))).toEqual(shown(lists));
  expect(shown(filterSpaces(lists, { text: " BOR ", status: "all" }))).toEqual([
    ["Stars", "BOREALIS"],
  ]);
  expect(shown(filterSpaces(lists, { text: "star", status: "all" }))).toEqual([
    ["Stars", "BOREALIS", "COMET"],
  ]);
  expect(shown(filterSpaces(lists, { text: "", status: "needs" }))).toEqual([["Stars", "COMET"]]);
  expect(shown(filterSpaces(lists, { text: "", status: "working" }))).toEqual([[null, "ATLAS"]]);
  expect(shown(filterSpaces(lists, { text: "star", status: "working" }))).toEqual([]);
  expect(shown(filterSpaces(lists, { text: "emp", status: "all" }))).toEqual([["Empty"]]);
  expect(shown(filterSpaces(lists, { text: "emp", status: "needs" }))).toEqual([]);
});
