import { EnvironmentId, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it } from "vite-plus/test";
import { local, project, remote } from "./fixtures.test-support";
import {
  arrangeSkills,
  scanAnswer,
  skillFilterFor,
  skillInputs,
  skillPlan,
  skillsView,
} from "./skillsList";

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
      [local, []],
      [remote, []],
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
      // A Space's folder is part of its source, so a moved Space is asked again.
      {
        kind: "list",
        environmentId: local,
        input: { projectId: "atlas" },
        cwd: "/workspace/atlas",
      },
      {
        kind: "list",
        environmentId: remote,
        input: { projectId: "atlas" },
        cwd: "/workspace/atlas",
      },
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

it("waits for a live machine's agents before the plan counts as complete", () => {
  const roster = { settled: true, live: new Map([[local, true]]) };
  // Its agents decide its folder scans, and its settings which of its projects are Spaces.
  expect(skillPlan(roster, [], new Map(), new Map())).toEqual({
    sources: [{ kind: "list", environmentId: local, input: {} }],
    pending: true,
    offline: 0,
  });
  expect(skillPlan(roster, [], new Map([[local, []]]), new Map()).pending).toBe(false);
});

it("reports a machine that cannot be reached as a failure, not as having no skills", () => {
  expect(skillsView([], new Map(), { pending: false, offline: 1 })).toEqual({
    skills: [],
    loading: false,
    failed: true,
  });
});

const skill = (name: string, description: string, providers: readonly string[]) => ({
  name,
  description,
  providers: providers.map((id) => ProviderInstanceId.make(id)),
  settingsEnabled: true,
  enabled: true,
});
const listed = (environmentId: EnvironmentId, skills: ReturnType<typeof skill>[]) => ({
  environmentId,
  result: AsyncResult.success({ mcpServers: [], skills }),
});
const settled = { pending: false, offline: 0 };

it("leaves out skills copied into hidden folders, by name or by path", () => {
  const scan = {
    kind: "scan" as const,
    environmentId: local,
    instanceId: ProviderInstanceId.make("claude"),
    cwd: "/srv",
  };
  const fromFolders = (...paths: string[]) =>
    ({
      instanceId: scan.instanceId,
      workspaceSnapshots: [
        {
          cwd: "/srv",
          skills: paths.map((path) => ({
            name: path.split("/").at(-2)!,
            path,
            enabled: true,
          })),
        },
      ],
    }) as unknown as ServerProvider;
  const scanned = scanAnswer(
    scan,
    fromFolders(
      "/home/me/.claude/skills/docx/SKILL.md",
      "/home/me/.claude/skills/synced/b1/.staging/16542/report/SKILL.md",
      "/home/me/.claude/skills/synced/b1/.staging/16542/copy/skills/memo/SKILL.md",
      "/home/me/.claude/skills/.replaced-1-x/brief/SKILL.md",
      "/home/me/claude-work/skills/synced/acct/.staging/123/plan/SKILL.md",
      // A Space's own skills, inside a hidden workspaces folder, stay.
      "/home/me/.workspaces/skills/project/.claude/skills/notes/SKILL.md",
    ),
    [],
  );
  const view = skillsView(
    [
      { environmentId: local, result: scanned },
      listed(remote, [
        skill(".replaced-16542-0hfrx7x5otm5", "A copy", ["claude"]),
        skill("anthropic-skills:.replaced-1-x", "A copy", ["claude"]),
      ]),
    ],
    new Map(),
    settled,
  );
  expect(view.skills.map(({ name }) => name)).toEqual(["docx", "notes"]);
});

it("filters skills by name, description and agent, and sorts them by agent", () => {
  const named = (id: string, displayName: string) =>
    ({ ...provider(id, "claudeAgent"), displayName }) as ServerProvider;
  const providers = new Map([
    [local, [provider("claude", "claudeAgent"), provider("codex", "codex"), named("all", "Work")]],
    [remote, [provider("codex", "codex"), named("all", "Personal")]],
  ]);
  const { skills } = skillsView(
    [
      listed(local, [
        skill("xlsx", "Spreadsheets", ["codex"]),
        skill("audit", "Check a repository", ["codex"]),
        skill("docx", "Word documents", ["claude"]),
        skill("pptx", "Slide decks", ["claude", "codex"]),
        skill("memo", "Write a memo", ["all"]),
      ]),
      listed(remote, [
        skill("memo", "Write a memo", ["all"]),
        skill("pptx", "Slide decks", ["codex"]),
      ]),
    ],
    providers,
    settled,
  );
  const agent = (id: string, label: string) => ({
    key: `agent:${JSON.stringify([id, label])}`,
    label,
  });
  expect(skills).toEqual([
    { name: "audit", description: "Check a repository", agents: [agent("codex", "Codex")] },
    { name: "docx", description: "Word documents", agents: [agent("claude", "Claude")] },
    {
      name: "memo",
      description: "Write a memo",
      // One instance id under two names is two agents.
      agents: [agent("all", "Personal"), agent("all", "Work")],
    },
    {
      name: "pptx",
      description: "Slide decks",
      // "Codex" on both machines is one agent.
      agents: [agent("claude", "Claude"), agent("codex", "Codex")],
    },
    { name: "xlsx", description: "Spreadsheets", agents: [agent("codex", "Codex")] },
  ]);
  const names = (by: "name" | "agent", text: string, status: string) =>
    arrangeSkills(skills, by, { text, status }).map(({ name }) => name);
  expect(names("name", "SLIDE", "all")).toEqual(["pptx"]);
  expect(names("name", "x", "all")).toEqual(["docx", "pptx", "xlsx"]);
  expect(names("name", "", agent("codex", "Codex").key)).toEqual(["audit", "pptx", "xlsx"]);
  // An instance whose id is "all" filters like any other.
  expect(names("name", "", agent("all", "Work").key)).toEqual(["memo"]);
  expect(names("agent", "", "all")).toEqual(["docx", "pptx", "audit", "xlsx", "memo"]);
});

it("shows every skill when the chosen agent offers none, or only one agent is left", () => {
  const claude = { key: "agent:claude", label: "Claude" };
  const codex = { key: "agent:codex", label: "Codex" };
  const chosen = { text: "doc", status: "agent:codex" };
  expect(skillFilterFor(chosen, [claude, codex])).toEqual(chosen);
  expect(skillFilterFor(chosen, [claude, { key: "agent:kiro", label: "Kiro" }])).toEqual({
    text: "doc",
    status: "all",
  });
  expect(skillFilterFor(chosen, [codex])).toEqual({ text: "doc", status: "all" });
});

it("reports a folder scan that found no snapshot as failed, instead of loading forever", () => {
  const scan = {
    kind: "scan" as const,
    environmentId: local,
    instanceId: ProviderInstanceId.make("claude"),
    cwd: "/srv",
  };
  expect(scanAnswer(scan, undefined, [])._tag).toBe("Failure");
});

it("changes a machine's refresh signal on a folder rescan, not on a fetched snapshot", () => {
  const settings = { mcpServers: {}, disabledSkills: [], projectSettingsOverrides: {} };
  const claude = { ...provider("claude", "claudeAgent"), skills: [] } as ServerProvider;
  const before = skillInputs(settings, [claude]);
  expect(
    skillInputs(settings, [
      { ...claude, workspaceRescannedAt: "2026-01-02T00:00:00.000Z" } as ServerProvider,
    ]),
  ).not.toBe(before);
  expect(skillInputs(settings, [{ ...claude, catalogDigest: "d2" } as ServerProvider])).not.toBe(
    before,
  );
  // An override moved to another project changes what that project's Spaces list.
  const moved = (projectId: string) =>
    skillInputs(
      {
        ...settings,
        projectSettingsOverrides: { [projectId]: { disabledSkills: ["docx"] } },
      } as unknown as typeof settings,
      [claude],
    );
  expect(moved("atlas")).not.toBe(moved("vega"));
  // The page's own scans bring snapshots and the catalog they were loaded with.
  expect(
    skillInputs(settings, [
      { ...claude, workspaceSnapshots: [], loadedCatalogDigest: "d1" } as ServerProvider,
    ]),
  ).toBe(before);
});
