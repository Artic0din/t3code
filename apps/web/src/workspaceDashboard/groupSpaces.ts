import type { Space } from "./model";
import { byName, hasText, isFiltering, type ListFilter } from "./sidebarLists";
import type { Sorts } from "./sidebarLists";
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

const newestFirst = (left: string, right: string) => right.localeCompare(left);
const MANUAL = { spaces: "manual", groups: "manual" } as const;

/** Spaces in no group come first. Within a list, pinned Spaces do, then the chosen order. */
export function groupSpaces(
  spaces: readonly Space[],
  groups: readonly SpaceGroup[],
  sorts: Pick<Sorts, "spaces" | "groups"> = MANUAL,
) {
  const placed = (space: Space, group: SpaceGroup | null) => {
    const names = spaceNames(space);
    return group?.spaces.findIndex((name) => names.includes(name)) ?? 0;
  };
  const lists = [null, ...groups].map((group) => ({
    group,
    spaces: spaces
      .filter((space) => groupOf(space, groups) === group)
      .toSorted(
        (left, right) =>
          Number(right.pinned) - Number(left.pinned) ||
          (sorts.spaces === "name"
            ? byName(left.project.title, right.project.title)
            : sorts.spaces === "activity"
              ? newestFirst(left.updatedAt, right.updatedAt)
              : placed(left, group) - placed(right, group)),
      ),
  }));
  const latest = ({ spaces }: (typeof lists)[number]) =>
    spaces.map(({ updatedAt }) => updatedAt).toSorted(newestFirst)[0] ?? "";
  const [loose, ...grouped] = lists;
  return [
    loose!,
    ...(sorts.groups === "name"
      ? grouped.toSorted((left, right) => byName(left.group!.name, right.group!.name))
      : sorts.groups === "activity"
        ? grouped.toSorted((left, right) => newestFirst(latest(left), latest(right)))
        : grouped),
  ];
}

/** A Space shows when its name or its group's matches, and its status does. */
export function filterSpaces(
  lists: ReturnType<typeof groupSpaces>,
  filter: ListFilter,
  attention?: ReadonlySet<Space>,
) {
  if (!isFiltering(filter)) return lists;
  return (
    lists
      .map(({ group, spaces }) => ({
        group,
        spaces: spaces.filter(
          (space) =>
            hasText(filter, space.project.title, group?.name ?? "") &&
            (filter.status === "all" ||
              (filter.status === "needs"
                ? (attention?.has(space) ?? space.waiting.length > 0)
                : space.workingCount > 0)),
        ),
      }))
      // A group found by its name stays, even empty, unless a status narrows the list.
      .filter(
        ({ group, spaces }) =>
          spaces.length > 0 ||
          (group !== null && filter.status === "all" && hasText(filter, group.name)),
      )
  );
}
