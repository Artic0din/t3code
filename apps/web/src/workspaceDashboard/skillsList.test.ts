import { EnvironmentId, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { local, project, remote } from "./fixtures.test-support";
import { skillPlan, skillsView } from "./skillsList";

const provider = (instanceId: string, driver: string, enabled = true) =>
  ({
    instanceId: ProviderInstanceId.make(instanceId),
    driver,
    enabled,
  }) as unknown as ServerProvider;

it("asks each reachable machine about its Spaces, and waits for or counts the rest", () => {
  const bare = EnvironmentId.make("bare");
  const away = EnvironmentId.make("away");
  const archived = { ...project("old", local), archivedAt: "2026-01-01T00:00:00.000Z" };
  const scratch = { ...project("notes", local), isScratch: true as const };
  const roster = (settled: boolean) => ({
    settled,
    live: new Map([
      [local, true],
      [remote, true],
      [bare, true],
      [away, false],
    ]),
  });
  const plan = skillPlan(
    roster(true),
    [project("atlas", local), project("atlas", remote), archived, scratch],
    new Map([
      [
        bare,
        [
          provider("claude", "claudeAgent"),
          provider("claude-off", "claudeAgent", false),
          provider("codex", "codex"),
        ],
      ],
    ]),
    new Map([[bare, { cwd: "/srv/t3", scratchWorkspaceRoot: "/srv/t3/scratch" }]]),
  );
  expect(plan).toEqual({
    sources: [
      { kind: "list", environmentId: local, input: { projectId: "atlas" } },
      { kind: "list", environmentId: remote, input: { projectId: "atlas" } },
      { kind: "list", environmentId: bare, input: {} },
      { kind: "scan", environmentId: bare, instanceId: "claude", cwd: "/srv/t3/scratch" },
    ],
    pending: false,
    offline: 1,
  });
  // Before the roster settles, a machine that is not live may still connect.
  expect(skillPlan(roster(false), [], new Map(), new Map())).toMatchObject({
    pending: true,
    offline: 0,
  });
});

it("reports a machine that cannot be reached as a failure, not as having no skills", () => {
  expect(skillsView([], new Map(), { pending: false, offline: 1 })).toEqual({
    skills: [],
    loading: false,
    failed: true,
  });
});
