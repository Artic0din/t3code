import { EnvironmentId, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { local, project, remote } from "./fixtures.test-support";
import {
  arrangeSkills,
  folderAnswer,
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
  expect(skillsView([], new Map(), { settled: true, offline: 1 })).toEqual({
    skills: [],
    loading: false,
    failed: true,
  });
});

it("stops loading a live machine whose config never comes once its sources fail, still waiting for the roster", () => {
  const roster = { settled: true, live: new Map([[local, true]]) };
  const plan = skillPlan(roster, [], new Map(), new Map());
  // The plan stays incomplete while the config is missing, but its one source failed waiting.
  expect(plan.pending).toBe(true);
  const late = { environmentId: local, result: AsyncResult.fail(new Error("No answer in time.")) };
  expect(skillsView([late], new Map(), { settled: roster.settled, offline: plan.offline })).toEqual(
    { skills: [], loading: false, failed: true },
  );
  // Before the roster settles, a machine with no sources yet may still bring Spaces.
  expect(skillsView([], new Map(), { settled: false, offline: 0 }).loading).toBe(true);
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
const settled = { settled: true, offline: 0 };

it("leaves out skills copied into hidden folders, by name or by path", () => {
  const claude = ProviderInstanceId.make("claude");
  const fromFolders = (...paths: string[]) =>
    ({
      instanceId: claude,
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
  const scanned = folderAnswer(
    "/srv",
    [
      {
        instanceId: claude,
        held: undefined,
        reply: fromFolders(
          "/home/me/.claude/skills/docx/SKILL.md",
          "/home/me/.claude/skills/synced/b1/.staging/16542/report/SKILL.md",
          "/home/me/.claude/skills/synced/b1/.staging/16542/copy/skills/memo/SKILL.md",
          "/home/me/.claude/skills/.replaced-1-x/brief/SKILL.md",
          "/home/me/claude-work/skills/synced/acct/.staging/123/plan/SKILL.md",
          // A Space's own skills, inside a hidden workspaces folder, stay.
          "/home/me/.workspaces/skills/project/.claude/skills/notes/SKILL.md",
        ),
      },
    ],
    { fresh: false, disabledSkills: [] },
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

const day = (n: number) => `2026-01-${String(n).padStart(2, "0")}T00:00:00.000Z`;
const folderSkill = (name: string, enabled = true) => ({
  name,
  path: `/srv/.claude/skills/${name}/SKILL.md`,
  enabled,
});
// An agent as the server sends it: last checked on `checked`, with `/srv` scanned on `scanned`.
const agentOn = (
  id: string,
  {
    checked,
    scanned,
    pending = false,
    skills = [],
  }: {
    checked: number;
    scanned?: number;
    pending?: boolean;
    skills?: ReturnType<typeof folderSkill>[];
  },
) =>
  ({
    ...provider(id, "codex"),
    checkedAt: day(checked),
    skills: [],
    workspaceSnapshots:
      scanned === undefined
        ? []
        : [
            {
              cwd: "/srv",
              checkedAt: day(scanned),
              slashCommands: [],
              ...(pending ? { slashCommandsPending: true } : {}),
              skills,
            },
          ],
  }) as unknown as ServerProvider;
const skillsOf = (result: ReturnType<typeof folderAnswer>) =>
  result._tag === "Success"
    ? result.value.skills.map(({ name, providers, enabled }) => [name, providers, enabled])
    : result._tag;
const codexId = ProviderInstanceId.make("codex");

afterEach(() => {
  vi.useRealTimers();
});

it("lists a folder from each agent's reply with the Space's skill settings, or its machine skills", () => {
  const kiro = ProviderInstanceId.make("kiro");
  const answer = folderAnswer(
    "/srv",
    [
      {
        instanceId: codexId,
        held: agentOn("codex", { checked: 1 }),
        reply: agentOn("codex", {
          checked: 3,
          scanned: 2,
          skills: [folderSkill("docx"), folderSkill("audit", false), folderSkill("memo")],
        }),
      },
      // An agent that scans no folder brings its machine skills, as `tools.list` does.
      {
        instanceId: kiro,
        held: { ...agentOn("kiro", { checked: 1 }), skills: [folderSkill("brief")] },
        reply: agentOn("kiro", { checked: 1 }),
      },
    ],
    { fresh: true, disabledSkills: ["DOCX"] },
  );
  expect(skillsOf(answer)).toEqual([
    ["docx", [codexId], false],
    ["memo", [codexId], true],
    ["brief", [kiro], true],
  ]);
});

it("fails a folder with no scan of its own, but not one whose commands are still pending", () => {
  const answer = (reply: ServerProvider | undefined, fresh = true) =>
    skillsOf(
      folderAnswer(
        "/srv",
        [{ instanceId: codexId, held: agentOn("codex", { checked: 1 }), reply }],
        {
          fresh,
          disabledSkills: [],
        },
      ),
    );
  // A folder the agent could not scan gets the machine's list in its place, stamped with its check.
  const standIn = agentOn("codex", { checked: 3, scanned: 3, pending: true });
  expect(answer(standIn)).toBe("Failure");
  expect(answer(standIn, false)).toBe("Failure");
  expect(answer(undefined)).toBe("Failure");
  const pending = agentOn("codex", {
    checked: 3,
    scanned: 2,
    pending: true,
    skills: [folderSkill("docx")],
  });
  expect(answer(pending)).toEqual([["docx", [codexId], true]]);
});

it("fails a rescan no newer than the server stamps the page held, whatever the browser's clock", () => {
  vi.useFakeTimers();
  // The browser's clock is years ahead of the machine's.
  vi.setSystemTime(new Date("2030-01-01T00:00:00.000Z"));
  const answer = (held: ServerProvider, scanned: number, fresh = true) =>
    skillsOf(
      folderAnswer(
        "/srv",
        [
          {
            instanceId: codexId,
            held,
            reply: agentOn("codex", { checked: 9, scanned, skills: [folderSkill("docx")] }),
          },
        ],
        { fresh, disabledSkills: [] },
      ),
    );
  const scannedBefore = agentOn("codex", { checked: 5, scanned: 6 });
  expect(answer(scannedBefore, 6)).toBe("Failure");
  expect(answer(scannedBefore, 5)).toBe("Failure");
  expect(answer(scannedBefore, 7)).toEqual([["docx", [codexId], true]]);
  // With no scan of the folder held, the agent's own last check is the floor.
  const checkedBefore = agentOn("codex", { checked: 5 });
  expect(answer(checkedBefore, 4)).toBe("Failure");
  expect(answer(checkedBefore, 6)).toEqual([["docx", [codexId], true]]);
  // A plain load takes the server's current scan, however old.
  expect(answer(scannedBefore, 4, false)).toEqual([["docx", [codexId], true]]);
});

it("fails a rescan from before the server's time at the tap, however new to the page", () => {
  const at = (ms: number) => `2026-01-01T00:00:00.${String(ms).padStart(3, "0")}Z`;
  // The machine checked at .003; the server scanned the folder at .008 for a `tools.list` the
  // page saw no stamp of. A failed rescan answers with that scan, at .012.
  const held = { ...agentOn("codex", { checked: 1 }), checkedAt: at(3) } as ServerProvider;
  const answer = (scanned: number, since: number) => {
    const reply = agentOn("codex", { checked: 1, scanned: 1, skills: [folderSkill("docx")] });
    return skillsOf(
      folderAnswer(
        "/srv",
        [
          {
            instanceId: codexId,
            held,
            reply: {
              ...reply,
              checkedAt: at(12),
              workspaceSnapshots: reply.workspaceSnapshots!.map((scan) => ({
                ...scan,
                checkedAt: at(scanned),
              })),
            },
          },
        ],
        { fresh: true, since: at(since), disabledSkills: [] },
      ),
    );
  };
  expect(answer(8, 10)).toBe("Failure");
  // A scan from the server's time at the tap on is new, even one that ties the machine's check.
  expect(answer(10, 10)).toEqual([["docx", [codexId], true]]);
  expect(answer(3, 3)).toEqual([["docx", [codexId], true]]);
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
  // A scan fills an agent's skills from its catalog, which its digest already names.
  const named = { ...claude, catalogDigest: "d1" } as ServerProvider;
  expect(
    skillInputs(settings, [
      { ...named, skills: [folderSkill("docx")], loadedCatalogDigest: "d1" } as ServerProvider,
    ]),
  ).toBe(skillInputs(settings, [named]));
  // With no digest, the skills are all there is to go on.
  expect(skillInputs(settings, [{ ...claude, skills: [folderSkill("docx")] }])).not.toBe(before);
});
