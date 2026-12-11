import type { Space } from "./model";
import type { SpaceGroup } from "./spaceGroups";

/** Every name a Space goes by on any machine, the one to file it under first. */
export function spaceNames({ project, copies }: Pick<Space, "project" | "copies">) {
  const local = (copy: Space["project"]) => copy.environmentId + ":" + copy.id;
  const shared = (copy: Space["project"]) => copy.repositoryIdentity?.canonicalKey;
  return [
    ...new Set([
      shared(project) ?? local(project),
      ...copies.flatMap((copy) => [shared(copy) ?? local(copy), local(copy)]),
    ]),
  ] as [string, ...string[]];
}

export function groupOf(space: Space, groups: readonly SpaceGroup[]) {
  const names = spaceNames(space);
  return groups.find((group) => group.spaces.some((name) => names.includes(name))) ?? null;
}

/** Spaces in no group come first. Within a group, pinned Spaces do. */
export function groupSpaces(spaces: readonly Space[], groups: readonly SpaceGroup[]) {
  const sorted = spaces.toSorted((left, right) => Number(right.pinned) - Number(left.pinned));
  return [null, ...groups].map((group) => ({
    group,
    spaces: sorted.filter((space) => groupOf(space, groups) === group),
  }));
}
