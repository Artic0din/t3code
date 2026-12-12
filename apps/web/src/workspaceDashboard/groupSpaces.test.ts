import { expect, it } from "vite-plus/test";

import { local, project, remote } from "./fixtures.test-support";
import { filterSpaces, groupSpaces, spaceNames } from "./groupSpaces";
import { deriveWorkspace } from "./model";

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

it("filters by the same open decisions as Home", () => {
  const spaces = spacesOf(project("a"), project("b"));
  expect(
    filterSpaces(groupSpaces(spaces, []), { status: "needs", text: "" }, new Set([spaces[1]!]))[0]
      ?.spaces,
  ).toEqual([spaces[1]]);
});
