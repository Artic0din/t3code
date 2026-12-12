import { EnvironmentId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { local, project, remote } from "./fixtures.test-support";
import { skillQueries } from "./skillsList";

it("asks every machine for its copy of each Space, and a machine with no Space for its own", () => {
  const bare = EnvironmentId.make("bare");
  const archived = { ...project("old", local), archivedAt: "2026-01-01T00:00:00.000Z" };
  const scratch = { ...project("notes", local), isScratch: true as const };
  expect(
    skillQueries(
      [project("atlas", local), project("atlas", remote), archived, scratch],
      [local, remote, bare],
    ),
  ).toEqual([
    { environmentId: local, input: { projectId: "atlas" } },
    { environmentId: remote, input: { projectId: "atlas" } },
    { environmentId: bare, input: {} },
  ]);
});
