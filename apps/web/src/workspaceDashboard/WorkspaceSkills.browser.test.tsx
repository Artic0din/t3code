import { createMemoryHistory } from "@tanstack/react-router";
import {
  ORCHESTRATION_V2_WS_METHODS,
  ProviderInstanceId,
  WS_METHODS,
  type AgentToolsList,
  type AgentToolsListInput,
  type OrchestrationV2ShellStreamItem,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";

import {
  answerRpc,
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, fakeTimers, render } from "../../test/render";
import { project } from "./fixtures.test-support";

// Lets a test send the app a config with changed settings, as the server does after a save.
const pushedConfig = vi.hoisted(() => ({
  last: null as { readonly config: Record<string, unknown> } | null,
  push: null as ((event: unknown) => void) | null,
}));

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer, Effect, Stream, Queue] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
    import("effect/Effect"),
    import("effect/Stream"),
    import("effect/Queue"),
  ]);
  // Like the real server, this one sends a folder's skills only when a client asks for them.
  const onDemand = <C extends { readonly environment: { readonly capabilities: object } }>(
    config: C,
  ): C => ({
    ...config,
    environment: {
      ...config.environment,
      capabilities: {
        ...config.environment.capabilities,
        providerWorkspaceSnapshotsOnDemand: true,
      },
    },
  });
  const driver: FakeDriver = {
    ...fakeDriver,
    connect: (entry) =>
      Effect.map(fakeDriver.connect(entry), (lease) => ({
        ...lease,
        session: {
          ...lease.session,
          initialConfig: Effect.map(lease.session.initialConfig, onDemand),
          subscribeServerConfig: (
            ...args: Parameters<typeof lease.session.subscribeServerConfig>
          ) => {
            const server = Stream.map(lease.session.subscribeServerConfig(...args), (event) => {
              if (event.type !== "snapshot") return event;
              const snapshot = { ...event, config: onDemand(event.config) };
              pushedConfig.last = snapshot;
              return snapshot;
            });
            const pushed = Stream.unwrap(
              Effect.map(Queue.unbounded<unknown>(), (queue) => {
                pushedConfig.push = (event) => Queue.offerUnsafe(queue, event);
                return Stream.fromQueue(queue) as typeof server;
              }),
            );
            return Stream.merge(server, pushed);
          },
        },
      })),
  };
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, driver) };
});

// One connection serves every test in this file. It sends no Spaces until a test serves them.
const shellStream = {
  queue: null as Queue.Queue<OrchestrationV2ShellStreamItem> | null,
  sequence: 1,
  served: false,
};
answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () =>
  Stream.unwrap(
    Effect.gen(function* () {
      shellStream.queue = yield* Queue.unbounded<OrchestrationV2ShellStreamItem>();
      return Stream.fromQueue(shellStream.queue);
    }),
  ),
);
// The server's clock when the page asks it: after every scan from before a tap, and no later
// than any scan after one.
answerRpc(WS_METHODS.serverProbe, () => Effect.succeed({ serverTime: "2999-01-01T00:00:00.000Z" }));
async function serve(projects: ReadonlyArray<ReturnType<typeof project>>) {
  await vi.waitFor(() => expect(shellStream.queue).not.toBeNull());
  shellStream.sequence += 1;
  shellStream.served = true;
  const snapshot: OrchestrationV2ShellStreamItem = {
    kind: "snapshot",
    snapshot: {
      schemaVersion: 1,
      snapshotSequence: shellStream.sequence,
      projects: [...projects],
      threads: [],
      archivedThreads: [],
    },
  };
  await act(() => {
    Queue.offerAllUnsafe(shellStream.queue!, [snapshot, { kind: "synchronized" }]);
  });
}

// No test may read a config left by the one before. `push` stays: it feeds the one connection.
function setup() {
  pushedConfig.last = null;
}

async function openSkills(options: Parameters<typeof installFakeEnvironment>[1] = {}) {
  setup();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const environment = installFakeEnvironment([], options);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/skills"] }));
  await router.load();
  const screen = await render(<AppRoot router={router} />, { router: false });
  return {
    main: page.getByRole("main"),
    async [Symbol.asyncDispose]() {
      await screen[Symbol.asyncDispose]();
      environment[Symbol.dispose]();
    },
  };
}

const skillNames = () =>
  [...page.getByRole("main").element().querySelectorAll("li strong")].map(
    (name) => name.firstChild?.textContent,
  );
// First: the connection has not sent this machine's Spaces yet.
it("waits for a machine's Spaces before saying it has no skills", async () => {
  const askedBeforeSpaces: boolean[] = [];
  using _lists = answerRpc(WS_METHODS.toolsList, () => {
    askedBeforeSpaces.push(!shellStream.served);
    return Effect.succeed({ mcpServers: [], skills: [] });
  });
  await using app = await openSkills();
  await expect.element(app.main.getByText("Loading skills")).toBeVisible();
  await serve([]);
  await expect.element(app.main.getByText("No skills found")).toBeVisible();
  expect(askedBeforeSpaces).not.toContain(true);
});

it("lists personal Claude skills on a machine with no Space", async () => {
  using _clock = fakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(2026, 9, 5, 23, 59, 30));
  const scratch = "/workspace/scratch";
  using _lists = answerRpc(WS_METHODS.toolsList, () =>
    Effect.succeed({ mcpServers: [], skills: [] }),
  );
  const rescans: string[] = [];
  // Claude reads skills only for a folder; its machine snapshot lists none. Every scan answers
  // with the same one, as a rescan that fails does.
  using _scan = answerRpc(
    WS_METHODS.serverRefreshProviders,
    ({ instanceId, cwd, fresh }: { instanceId?: string; cwd?: string; fresh?: boolean }) => {
      if (fresh === true) rescans.push(`${instanceId} ${cwd}`);
      return Effect.succeed({
        providers:
          instanceId === CLAUDE_PROVIDER.instanceId && cwd === scratch
            ? [
                {
                  ...CLAUDE_PROVIDER,
                  skills: [],
                  workspaceSnapshots: [
                    {
                      cwd,
                      checkedAt: "2026-01-01T00:00:00.000Z",
                      slashCommands: [],
                      skills: [
                        {
                          name: "personal-notes",
                          path: "/workspace/.claude/skills/personal-notes/SKILL.md",
                          description: "Keep notes in your own folder",
                          enabled: true,
                        },
                      ],
                    },
                  ],
                },
              ]
            : [],
      });
    },
  );
  await using app = await openSkills({
    providers: [CODEX_PROVIDER, { ...CLAUDE_PROVIDER, skills: [] }],
    scratchWorkspaceRoot: scratch,
  });
  await serve([]);
  await expect.element(app.main.getByText("Keep notes in your own folder")).toBeVisible();
  expect(skillNames()).toEqual(["personal-notes"]);
  await expect.element(app.main.getByLabelText("Filter skills by agent")).not.toBeInTheDocument();
  using _write = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("Denied"));
  await app.main.getByRole("button", { name: "Copy skill name" }).click();
  await app.main.getByRole("button", { name: "Copied" }).click();
  await expect.element(app.main.getByText("Couldn’t copy the skill name")).toBeVisible();
  expect(app.main.getByRole("button", { name: "Copied" }).elements()).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(60_000);
  await expect.element(app.main.getByText(/Last scan yesterday at/)).toBeVisible();
  // Refresh answered with the scan from before the tap keeps the rows and says so.
  await app.main.getByRole("button", { name: "Refresh skills" }).click();
  await expect.element(app.main.getByText("Some skills couldn’t be loaded")).toBeVisible();
  expect(skillNames()).toEqual(["personal-notes"]);
  expect(rescans).toEqual([`${CLAUDE_PROVIDER.instanceId} ${scratch}`]);
});

it("asks a machine about two Spaces at a time, on first load, on a change and on Refresh", async () => {
  const empty: AgentToolsList = { mcpServers: [], skills: [] };
  let open = 0;
  // Every question to the machine, in order; each waits until the test answers it.
  const asked: Array<{
    /** `list <project>`, or `scan <agent> <folder>` for a rescan past the machine's cache. */
    readonly name: string;
    /** Questions asked and not yet answered when this one was asked. */
    readonly open: number;
    readonly answer: (list?: AgentToolsList) => void;
  }> = [];
  const hold = <A,>(name: string, reply: (list?: AgentToolsList) => A) =>
    Effect.promise(
      () =>
        new Promise<A>((resolve) => {
          asked.push({
            name,
            open: open++,
            answer: (list) => {
              open -= 1;
              resolve(reply(list));
            },
          });
        }),
    );
  using _lists = answerRpc(WS_METHODS.toolsList, ({ projectId }: AgentToolsListInput) =>
    projectId === undefined
      ? Effect.succeed(empty)
      : hold(`list ${projectId}`, (list) => list ?? empty),
  );
  // The machine-wide Claude scan left from the last test's empty machine answers at once.
  using _scans = answerRpc(
    WS_METHODS.serverRefreshProviders,
    ({ instanceId, cwd, fresh }: { instanceId?: string; cwd?: string; fresh?: boolean }) =>
      fresh === true && cwd !== undefined
        ? hold(`scan ${instanceId} ${cwd}`, () => ({
            providers: [
              {
                ...[CODEX_PROVIDER, CLAUDE_PROVIDER].find(
                  (provider) => provider.instanceId === instanceId,
                ),
                workspaceSnapshots: [
                  { cwd, checkedAt: "2999-01-01T00:00:00.000Z", slashCommands: [], skills: [] },
                ],
              },
            ],
          }))
        : Effect.succeed({ providers: [] }),
  );
  await using app = await openSkills({ providers: [CODEX_PROVIDER, CLAUDE_PROVIDER] });
  await serve(["cygnus", "deneb", "electra"].map((id) => project(id, ENVIRONMENT_ID)));
  await vi.waitFor(() => expect(asked).toHaveLength(2));
  await act(() =>
    asked[0]!.answer({
      mcpServers: [],
      skills: [
        {
          name: "first-answer",
          description: "Listed before the others answer",
          providers: [ProviderInstanceId.make(CODEX_PROVIDER.instanceId)],
          settingsEnabled: true,
          enabled: true,
        },
      ],
    }),
  );
  await expect.element(app.main.getByText("Listed before the others answer")).toBeVisible();
  // A partial list must not look complete, but its rows need no blocking label.
  const refresh = app.main.getByRole("button", { name: "Refresh skills" });
  await expect.element(refresh).toHaveAttribute("aria-busy", "true");
  await expect.element(app.main.getByText("Loading skills")).not.toBeInTheDocument();
  await vi.waitFor(() => expect(asked).toHaveLength(3));
  await act(() => {
    asked[1]!.answer();
    asked[2]!.answer();
  });
  await expect.element(refresh).toHaveAttribute("aria-busy", "false");

  // A settings change refreshes every Space's list, still two at a time.
  await vi.waitFor(() => expect(pushedConfig.last).not.toBeNull());
  const { config } = pushedConfig.last!;
  await act(() =>
    pushedConfig.push!({
      ...pushedConfig.last,
      config: { ...config, settings: { ...(config.settings as object), disabledSkills: ["x"] } },
    }),
  );
  await vi.waitFor(() => expect(asked).toHaveLength(5));
  await act(() => asked[3]!.answer());
  await vi.waitFor(() => expect(asked).toHaveLength(6));
  expect(asked.map((question) => question.open)).toEqual([0, 1, 1, 0, 1, 1]);
  expect(new Set(asked.slice(0, 3).map((question) => question.name)).size).toBe(3);
  expect(new Set(asked.slice(3).map((question) => question.name)).size).toBe(3);
  await act(() => {
    asked[4]!.answer();
    asked[5]!.answer();
  });
  await expect.element(refresh).toHaveAttribute("aria-busy", "false");

  // Refresh rescans each Space's folder past the machine's cache with one agent at a time and
  // lists it from those scans: two Spaces at a time, whatever the number of agents.
  await refresh.click();
  await vi.waitFor(() => expect(asked).toHaveLength(8));
  expect(asked.slice(6).map((question) => question.open)).toEqual([0, 1]);
  for (let index = 6; index < 12; index += 1) {
    await vi.waitFor(() => expect(asked.length).toBeGreaterThan(index));
    await expect.element(refresh).toHaveAttribute("aria-busy", "true");
    await act(() => asked[index]!.answer());
  }
  await expect.element(refresh).toHaveAttribute("aria-busy", "false");
  const refreshed = asked.slice(6);
  expect(refreshed).toHaveLength(6);
  expect(Math.max(...refreshed.map((question) => question.open))).toBe(1);
  for (const id of ["cygnus", "deneb", "electra"]) {
    expect(refreshed.map((question) => question.name).filter((name) => name.includes(id))).toEqual([
      `scan ${CODEX_PROVIDER.instanceId} /workspace/${id}`,
      `scan ${CLAUDE_PROVIDER.instanceId} /workspace/${id}`,
    ]);
  }
});

it("rescans each agent once per Space on Refresh, and lists the Space from those scans", async () => {
  const cwd = "/workspace/lyra";
  // Like the server: a rescan drops the other agents' scans of the folder, and `tools.list`
  // scans each agent that has none.
  const kept = new Set<string>();
  const scans: string[] = [];
  let lists = 0;
  let stamp = 0;
  const agents = [CODEX_PROVIDER, CLAUDE_PROVIDER];
  const folderSkills = {
    [CODEX_PROVIDER.instanceId]: ["codex-notes"],
    [CLAUDE_PROVIDER.instanceId]: ["claude-notes", "space-off"],
  };
  const scan = (instanceId: string) => {
    scans.push(instanceId);
    kept.add(instanceId);
  };
  // The config names each agent's machine catalog by digest; the first scan that asks brings it.
  const catalog = (instanceId: string) => ({
    catalogDigest: `${instanceId}-catalog`,
    skills: [
      { name: `${instanceId}-machine`, path: `/home/${instanceId}/SKILL.md`, enabled: true },
    ],
  });
  using _lists = answerRpc(WS_METHODS.toolsList, ({ projectId }: AgentToolsListInput) => {
    if (projectId !== "lyra") return Effect.succeed({ mcpServers: [], skills: [] });
    lists += 1;
    for (const { instanceId } of agents) if (!kept.has(instanceId)) scan(instanceId);
    return Effect.succeed({ mcpServers: [], skills: [] });
  });
  using _scans = answerRpc(
    WS_METHODS.serverRefreshProviders,
    (input: { instanceId: string; cwd?: string; fresh?: boolean }) => {
      const agent = agents.find(({ instanceId }) => instanceId === input.instanceId);
      if (input.cwd !== cwd || agent === undefined) return Effect.succeed({ providers: [] });
      if (input.fresh === true) {
        for (const { instanceId } of agents)
          if (instanceId !== agent.instanceId) kept.delete(instanceId);
        scan(agent.instanceId);
      } else if (!kept.has(agent.instanceId)) {
        scan(agent.instanceId);
      }
      stamp += 1;
      return Effect.succeed({
        providers: [
          {
            ...agent,
            ...catalog(agent.instanceId),
            workspaceSnapshots: [
              {
                cwd,
                checkedAt: `2999-01-01T00:00:${String(stamp).padStart(2, "0")}.000Z`,
                slashCommands: [],
                skills: folderSkills[agent.instanceId]!.map((name) => ({
                  name,
                  path: `${cwd}/.claude/skills/${name}/SKILL.md`,
                  enabled: true,
                })),
              },
            ],
          },
        ],
      });
    },
  );
  await using app = await openSkills({
    providers: agents.map((agent) => ({
      ...agent,
      catalogDigest: catalog(agent.instanceId).catalogDigest,
      skills: [],
    })),
    settings: { projectSettingsOverrides: { lyra: { disabledSkills: { "space-off": true } } } },
  });
  await serve([project("lyra", ENVIRONMENT_ID)]);
  await vi.waitFor(() => expect(lists).toBe(1));
  const refresh = app.main.getByRole("button", { name: "Refresh skills" });
  await expect.element(refresh).toHaveAttribute("aria-busy", "false");
  scans.length = 0;
  await refresh.click();
  await vi.waitFor(() => expect(skillNames()).toEqual(["claude-notes", "codex-notes"]));
  await expect.element(refresh).toHaveAttribute("aria-busy", "false");
  expect(scans).toEqual([CODEX_PROVIDER.instanceId, CLAUDE_PROVIDER.instanceId]);
  expect(lists).toBe(1);
});

it("keeps a Space's skills and says so when Refresh's rescan finds no new scan", async () => {
  const listed: string[] = [];
  let skill = "before-refresh";
  using _lists = answerRpc(WS_METHODS.toolsList, ({ projectId }: AgentToolsListInput) => {
    // The last test's Spaces are listed too until this one's arrive.
    if (projectId === "fornax") listed.push(projectId);
    return Effect.succeed({
      mcpServers: [],
      skills:
        projectId === undefined
          ? []
          : [
              {
                name: skill,
                providers: [ProviderInstanceId.make(CODEX_PROVIDER.instanceId)],
                settingsEnabled: true,
                enabled: true,
              },
            ],
    });
  });
  // A rescan that fails is answered with the folder's last scan, or with the machine's list in
  // its place, stamped with the machine's check, when it has none.
  let rescan: "stand-in" | "older" | "new" = "stand-in";
  const scanned: string[] = [];
  const reply = (cwd: string) => {
    if (rescan === "stand-in") {
      return {
        cwd,
        checkedAt: CODEX_PROVIDER.checkedAt,
        slashCommands: [],
        slashCommandsPending: true,
        skills: [],
      };
    }
    return {
      cwd,
      // Server times on either side of the tap; a new scan may still be missing its commands.
      // The older one follows the machine's last check: a scan the page never fetched.
      checkedAt: rescan === "new" ? "2999-01-01T00:00:00.000Z" : "2026-06-01T00:00:00.000Z",
      slashCommands: [],
      slashCommandsPending: rescan === "new",
      skills: [{ name: skill, path: `${cwd}/.codex/skills/${skill}/SKILL.md`, enabled: true }],
    };
  };
  using _scans = answerRpc(
    WS_METHODS.serverRefreshProviders,
    ({ cwd, fresh }: { cwd?: string; fresh?: boolean }) => {
      if (fresh === true && cwd !== undefined) scanned.push(cwd);
      return Effect.succeed({
        providers:
          fresh === true && cwd !== undefined
            ? [{ ...CODEX_PROVIDER, workspaceSnapshots: [reply(cwd)] }]
            : [],
      });
    },
  );
  await using app = await openSkills();
  await serve([project("fornax", ENVIRONMENT_ID)]);
  await expect.element(app.main.getByRole("heading", { name: "before-refresh" })).toBeVisible();
  expect(listed).toEqual(["fornax"]);
  skill = "after-refresh";
  const refresh = app.main.getByRole("button", { name: "Refresh skills" });
  const failure = app.main.getByText("Some skills couldn’t be loaded");
  for (const [index, kind] of (["stand-in", "older"] as const).entries()) {
    rescan = kind;
    await refresh.click();
    await vi.waitFor(() => expect(scanned).toHaveLength(index + 1));
    await expect.element(refresh).toHaveAttribute("aria-busy", "false");
    await expect.element(failure).toBeVisible();
    expect(skillNames()).toEqual(["before-refresh"]);
  }

  // A rescan that completes after the tap lists the Space from it.
  rescan = "new";
  await refresh.click();
  await expect.element(app.main.getByRole("heading", { name: "after-refresh" })).toBeVisible();
  await expect.element(failure).not.toBeInTheDocument();
  expect(scanned).toEqual(Array.from({ length: 3 }, () => "/workspace/fornax"));
  expect(listed).toEqual(["fornax"]);
});

it("ends a Space's Refresh at its deadline, so a late reply from one agent starts no other scan", async () => {
  const cwd = "/workspace/vela";
  // Every rescan past the machine's cache, in order. The first one answers only when released.
  const rescans: string[] = [];
  let release = () => {};
  using _lists = answerRpc(WS_METHODS.toolsList, () =>
    Effect.succeed({ mcpServers: [], skills: [] }),
  );
  using _scans = answerRpc(
    WS_METHODS.serverRefreshProviders,
    ({ instanceId, cwd: folder, fresh }: { instanceId: string; cwd?: string; fresh?: boolean }) => {
      const agent = [CODEX_PROVIDER, CLAUDE_PROVIDER].find(
        (candidate) => candidate.instanceId === instanceId,
      );
      if (fresh !== true || folder !== cwd || agent === undefined) {
        return Effect.succeed({ providers: [] });
      }
      rescans.push(instanceId);
      const reply = {
        providers: [
          {
            ...agent,
            workspaceSnapshots: [
              { cwd, checkedAt: "2999-01-01T00:00:01.000Z", slashCommands: [], skills: [] },
            ],
          },
        ],
      };
      return rescans.length > 1
        ? Effect.succeed(reply)
        : Effect.promise(() => new Promise((resolve) => (release = () => resolve(reply))));
    },
  );
  await using app = await openSkills({ providers: [CODEX_PROVIDER, CLAUDE_PROVIDER] });
  await serve([project("vela", ENVIRONMENT_ID)]);
  const refresh = app.main.getByRole("button", { name: "Refresh skills" });
  const failure = app.main.getByRole("alert");
  await expect.element(refresh).toHaveAttribute("aria-busy", "false");
  // The clock runs in real time, and jumps past the question's deadline when told.
  using _clock = fakeTimers({ shouldAdvanceTime: true });
  await refresh.click();
  await vi.waitFor(() => expect(rescans).toEqual([CODEX_PROVIDER.instanceId]));
  await vi.advanceTimersByTimeAsync(40_000);
  await expect.element(failure).toBeVisible();
  await expect.element(refresh).toHaveAttribute("aria-busy", "false");
  // A tap waits for the late question; its reply then ends that Refresh before Claude's scan.
  await refresh.click();
  release();
  await vi.waitFor(() =>
    expect(rescans).toEqual([
      CODEX_PROVIDER.instanceId,
      CODEX_PROVIDER.instanceId,
      CLAUDE_PROVIDER.instanceId,
    ]),
  );
  await expect.element(failure).not.toBeInTheDocument();
  await expect.element(refresh).toHaveAttribute("aria-busy", "false");
});
