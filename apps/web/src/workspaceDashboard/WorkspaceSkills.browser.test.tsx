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
import { act, render } from "../../test/render";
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
  const scratch = "/workspace/scratch";
  using _lists = answerRpc(WS_METHODS.toolsList, () =>
    Effect.succeed({ mcpServers: [], skills: [] }),
  );
  // Claude reads skills only for a folder; its machine snapshot lists none.
  using _scan = answerRpc(
    WS_METHODS.serverRefreshProviders,
    ({ instanceId, cwd }: { instanceId?: string; cwd?: string }) =>
      Effect.succeed({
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
      }),
  );
  await using app = await openSkills({
    providers: [CODEX_PROVIDER, { ...CLAUDE_PROVIDER, skills: [] }],
    scratchWorkspaceRoot: scratch,
  });
  await serve([]);
  await expect.element(app.main.getByText("Keep notes in your own folder")).toBeVisible();
  expect(skillNames()).toEqual(["personal-notes"]);
});

it("asks a machine about two Spaces at a time, on first load, on a change and on Refresh", async () => {
  let open = 0;
  const empty: AgentToolsList = { mcpServers: [], skills: [] };
  const asked: Array<{
    readonly projectId: string | undefined;
    /** Spaces asked and not yet answered when this one was asked. */
    readonly open: number;
    readonly answer: (list: AgentToolsList) => void;
  }> = [];
  using _lists = answerRpc(WS_METHODS.toolsList, ({ projectId }: AgentToolsListInput) =>
    Effect.promise(
      () =>
        new Promise<AgentToolsList>((resolve) => {
          if (projectId === undefined) return resolve(empty);
          asked.push({
            projectId,
            open: open++,
            answer: (list) => {
              open -= 1;
              resolve(list);
            },
          });
        }),
    ),
  );
  const scans: unknown[] = [];
  using _scans = answerRpc(
    WS_METHODS.serverRefreshProviders,
    ({ instanceId, cwd, fresh }: { instanceId?: string; cwd?: string; fresh?: boolean }) => {
      scans.push({ instanceId, cwd, fresh });
      return Effect.succeed({ providers: [] });
    },
  );
  await using app = await openSkills();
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
    asked[1]!.answer(empty);
    asked[2]!.answer(empty);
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
  await act(() => asked[3]!.answer(empty));
  await vi.waitFor(() => expect(asked).toHaveLength(6));
  expect(asked.map((question) => question.open)).toEqual([0, 1, 1, 0, 1, 1]);
  expect(new Set(asked.map((question) => question.projectId)).size).toBe(3);
  expect(new Set(asked.slice(3).map((question) => question.projectId)).size).toBe(3);
  await act(() => {
    asked[4]!.answer(empty);
    asked[5]!.answer(empty);
  });
  await expect.element(refresh).toHaveAttribute("aria-busy", "false");

  // Refresh rescans each Space's folder past the machine's cache, then lists it, two at a time.
  expect(scans).toEqual([]);
  await refresh.click();
  await vi.waitFor(() => expect(asked).toHaveLength(8));
  await expect.element(refresh).toHaveAttribute("aria-busy", "true");
  await act(() => asked[6]!.answer(empty));
  await vi.waitFor(() => expect(asked).toHaveLength(9));
  expect(asked.slice(6).map((question) => question.open)).toEqual([0, 1, 1]);
  expect(new Set(asked.slice(6).map((question) => question.projectId)).size).toBe(3);
  expect(scans).toEqual(
    asked.slice(6).map(({ projectId }) => ({
      instanceId: CODEX_PROVIDER.instanceId,
      cwd: `/workspace/${projectId}`,
      fresh: true,
    })),
  );
});
