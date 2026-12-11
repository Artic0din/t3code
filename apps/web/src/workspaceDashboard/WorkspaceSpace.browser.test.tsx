import { setup } from "./workspaceDashboard.browser-fixtures";
import { RegistryContext } from "@effect/atom-react";
import {
  GitRefName,
  MessageId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  type ScheduledTaskListResult,
} from "@t3tools/contracts";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@t3tools/client-runtime/state/threads";
import { EMPTY_SHELL_STATE, type EnvironmentShellState } from "@t3tools/client-runtime/state/shell";
import type { OlderSettledPages } from "@t3tools/client-runtime/state/threads";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";

import { fixtureTime, local, project, remote, shell } from "./fixtures.test-support";

import { makeThreadProjectionFixture } from "../test-fixtures";

const { WorkspaceSpace } = await import("./WorkspaceSpace");
const { olderSettledThreads, threadEnvironment } = await import("../state/threads");
const { environmentShell } = await import("../state/shell");
const { serverEnvironment } = await import("../state/server");
const { environmentPresentations } = await import("../state/presentation");

it("S9: clears the prompt and file when navigating between Spaces with the same id on different machines", async () => {
  const first = project("shared", local);
  const second = project("shared", remote);
  const { registry, detailSubscription } = setup([], [first, second]);
  using _detail = detailSubscription;
  const space = (p: typeof first) => (
    <RegistryContext.Provider value={registry}>
      <WorkspaceSpace projectRef={{ environmentId: p.environmentId, projectId: p.id }} />
    </RegistryContext.Provider>
  );
  await using screen = await render(space(first));
  const editor = screen.getByRole("textbox");
  await editor.fill("First machine only");
  const payload = new DataTransfer();
  payload.items.add(new File(["draft"], "first.txt", { type: "text/plain" }));
  await act(async () => {
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: payload, bubbles: true, cancelable: true }),
      );
  });
  await expect.element(screen.getByRole("button", { name: "Remove first.txt" })).toBeVisible();
  await screen.rerender(space(second));
  await expect.element(editor).toHaveValue("");
  await expect
    .element(screen.getByRole("button", { name: "Remove first.txt" }))
    .not.toBeInTheDocument();
});

it.each(["cached", "paged"] as const)(
  "S5: shows the named lead's last reply from %s detail and reads only that lead",
  async (source) => {
    const owner = project("atlas", local, "Atlas");
    const lead = shell("Atlas lead", owner, { latestVisibleMessage: null });
    const peer = shell("Update the logo", owner);
    const { registry, detailSubscription, state } = setup([lead, peer], [owner]);
    using _detail = detailSubscription;
    const when = DateTime.makeUnsafe(fixtureTime);
    const message = {
      id: MessageId.make("reply"),
      threadId: lead.id,
      runId: null,
      nodeId: null,
      role: "assistant" as const,
      createdBy: "agent" as const,
      creationSource: "provider" as const,
      text: "The release is ready.\nCI passed.\nReady to roll out.",
      attachments: [],
      streaming: false,
      createdAt: when,
      updatedAt: when,
    };
    const projection = makeThreadProjectionFixture();
    const prompt = {
      ...message,
      role: "user" as const,
      id: MessageId.make("prompt"),
      text: "Check CI",
    };
    const inherited = {
      ...message,
      id: MessageId.make("inherited"),
      threadId: ThreadId.make("previous-thread"),
      text: "Inherited reply",
    };
    const known: EnvironmentThreadState = {
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      status: source === "cached" ? "cached" : "live",
      data: Option.some({
        ...projection,
        messages: [
          message,
          prompt,
          inherited,
          {
            ...message,
            id: MessageId.make("streaming"),
            text: "Unfinished reply",
            streaming: true,
          },
        ],
      }),
    };
    const initial: EnvironmentThreadState =
      source === "cached"
        ? known
        : {
            ...known,
            data: Option.some({
              ...projection,
              messages: [
                prompt,
                inherited,
                {
                  ...message,
                  id: MessageId.make("streaming"),
                  text: "Unfinished reply",
                  streaming: true,
                },
              ],
            }),
            history: { ...known.history, historyCursor: "one-page", hasMoreHistory: true },
          };
    const detail = Atom.make(AsyncResult.success(initial));
    using loadEarlier = vi
      .spyOn(threadEnvironment.loadEarlierHistory, "run")
      .mockImplementation((_, target) =>
        Effect.sync(() => {
          expect(target).toEqual({ environmentId: local, input: { threadId: lead.id } });
          registry.set(detail, AsyncResult.success(known));
          return { _tag: "loaded" } as const;
        }),
      );
    state.detailStream.mockReturnValue(detail);
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <WorkspaceSpace projectRef={{ environmentId: owner.environmentId, projectId: owner.id }} />
      </RegistryContext.Provider>,
      { router: "/" },
    );
    await expect
      .element(screen.getByText(/The release is ready[\s\S]*CI passed[\s\S]*Ready to roll out/))
      .toBeVisible();
    await expect.element(screen.getByText("Unfinished reply")).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: "Open lead chat" }))
      .toHaveAttribute("href", `/${local}/Atlas%20lead`);
    expect(loadEarlier).toHaveBeenCalledTimes(source === "paged" ? 1 : 0);
    expect(state.detailStream.mock.calls).not.toHaveLength(0);
    expect(state.detailStream.mock.calls.every(([, id]) => id === lead.id)).toBe(true);
    await screen.getByRole("button", { name: /^Chats/ }).click();
    await expect.element(screen.getByText("The release is ready.")).not.toBeInTheDocument();
  },
);

it("S4: withholds counts for resources whose state is unknown", async () => {
  const owner = project("empty");
  const { registry, detailSubscription } = setup([], [owner]);
  using _detail = detailSubscription;
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceSpace projectRef={{ environmentId: owner.environmentId, projectId: owner.id }} />
    </RegistryContext.Provider>,
  );
  const tabs = screen.getByRole("navigation", { name: "Space sections" });
  for (const label of ["Overview", "Chats", "PRs", "Files"]) {
    await expect
      .element(tabs.getByRole("button", { name: new RegExp(`^${label}\\s*0$`) }))
      .toBeVisible();
  }
  await expect.element(tabs.getByRole("button", { name: "Meetings", exact: true })).toBeVisible();
  await expect
    .element(tabs.getByRole("button", { name: "Automations", exact: true }))
    .toBeVisible();
});

it("S14: keeps the retired lead's indexed file, PR and settled child after a real rollover", async () => {
  const owner = project("rollover", local, "Atlas");
  const when = DateTime.makeUnsafe(fixtureTime);
  const later = DateTime.makeUnsafe("2026-02-01T00:00:00.000Z");
  const lead = shell("Release planning", owner, {
    id: ThreadId.make("retiring-lead"),
    pinnedAt: when,
    latestUserMessageAt: when,
    pullRequests: [
      {
        host: "github.com",
        repository: "example/atlas",
        url: "https://github.com/example/atlas/pull/1",
        number: 1,
        source: "manual",
        linkedAt: fixtureTime,
        stack: null,
        snapshot: {
          state: "open",
          title: "Publish the handoff",
          headBranch: GitRefName.make("handoff"),
          baseBranch: GitRefName.make("main"),
          isDraft: false,
          updatedAt: fixtureTime,
          syncedAt: fixtureTime,
          checksState: "pending",
        },
      },
    ],
  });
  const child = shell("Prepare the handoff", owner, {
    settledAt: when,
    forkedFrom: { type: "run", threadId: lead.id, runId: RunId.make("fork-source") },
  });
  const { registry, detailSubscription, state } = setup([lead, child], [owner]);
  using _detail = detailSubscription;
  const shellState = Atom.make(AsyncResult.success(EMPTY_SHELL_STATE));
  using _shell = vi.spyOn(environmentShell, "stateAtom").mockReturnValue(shellState);
  using _counts = vi
    .spyOn(olderSettledThreads, "olderSettledAtom")
    .mockReturnValue(Atom.make(null));
  const pages = Atom.make<OlderSettledPages>({ reads: [], frontier: null, status: "pending" });
  using older = vi.spyOn(olderSettledThreads, "pagesAtom").mockReturnValue(pages);
  const projection = makeThreadProjectionFixture();
  const attachment = {
    id: MessageId.make("handoff"),
    threadId: lead.id,
    runId: null,
    nodeId: null,
    role: "user" as const,
    createdBy: "user" as const,
    creationSource: "web" as const,
    text: "",
    attachments: [
      {
        type: "file" as const,
        id: "handoff-doc",
        name: "handoff.pdf",
        mimeType: "application/pdf",
        sizeBytes: 12,
      },
    ],
    streaming: false,
    createdAt: when,
    updatedAt: when,
  };
  const detail = Atom.make(
    AsyncResult.success<EnvironmentThreadState>({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      status: "live",
      data: Option.some({ ...projection, messages: [attachment] }),
    }),
  );
  state.detailStream.mockReturnValue(detail);
  const space = () => (
    <RegistryContext.Provider value={registry}>
      <WorkspaceSpace projectRef={{ environmentId: owner.environmentId, projectId: owner.id }} />
    </RegistryContext.Provider>
  );
  await using screen = await render(space());
  const openLead = screen.getByRole("link", { name: "Open lead chat" });
  await expect.element(openLead).toHaveAttribute("href", `/${local}/retiring-lead`);
  const next = shell("Atlas lead", owner, { id: ThreadId.make("new-lead"), createdAt: later });
  const retired = shell(lead.title, owner, {
    ...lead.source,
    pinnedAt: null,
    settledAt: later,
    updatedAt: later,
  });
  state.threads = [child, next];
  registry.set(
    shellState,
    AsyncResult.success<EnvironmentShellState>({
      ...EMPTY_SHELL_STATE,
      status: "live",
      generation: 1,
      snapshot: Option.some({
        snapshotSequence: 42,
        schemaVersion: 1,
        threads: [child.source, next.source],
        archivedThreads: [],
        projects: [],
        olderSettled: {
          before: DateTime.formatIso(later),
          asOfSequence: 42,
          counts: [{ projectId: owner.id, count: 1 }],
        },
      }),
    }),
  );
  registry.set(
    detail,
    AsyncResult.success({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      status: "live",
      data: Option.some(projection),
    }),
  );
  await screen.rerender(space());
  await expect.element(openLead).toHaveAttribute("href", `/${local}/new-lead`);
  expect(older).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Files", exact: true }).click();
  await expect.element(screen.getByText("Loading files…")).toBeVisible();
  expect(older).toHaveBeenCalledWith(
    { environmentId: local, projectIds: [owner.id] },
    expect.any(Number),
  );
  registry.set(pages, {
    reads: [{ threads: [retired.source], snapshotSequence: 42 }],
    frontier: null,
    status: "ready",
  });
  await expect.element(screen.getByRole("button", { name: "handoff.pdf" })).toBeVisible();
  await screen.getByRole("button", { name: /^PRs/ }).click();
  await expect
    .element(screen.getByRole("link", { name: /Publish the handoff.*Checks pending/ }))
    .toBeVisible();
  await screen.getByRole("button", { name: /^Chats/ }).click();
  await expect.element(screen.getByRole("link", { name: /Prepare the handoff/ })).toBeVisible();
});

it.each([
  ["cached", null, "Lead history is offline."],
  ["live", null, "The lead has not replied yet."],
  ["live", "Failed to load", "Lead history is unavailable."],
] as const)(
  "explains missing catch-up for %s detail with error %s",
  async (status, error, label) => {
    const owner = project("catch-up", local, "Catch-up");
    const lead = shell("Catch-up lead", owner);
    const { registry, detailSubscription, state } = setup([lead], [owner]);
    using _detail = detailSubscription;
    state.detailStream.mockReturnValue(
      Atom.make(
        AsyncResult.success<EnvironmentThreadState>({
          ...EMPTY_ENVIRONMENT_THREAD_STATE,
          status,
          history: {
            ...EMPTY_ENVIRONMENT_THREAD_STATE.history,
            error,
            historyCursor: error ? "next" : null,
          },
        }),
      ),
    );
    using retry = vi
      .spyOn(threadEnvironment.loadEarlierHistory, "run")
      .mockReturnValue(Effect.succeed({ _tag: "loaded" }));
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <WorkspaceSpace projectRef={{ environmentId: owner.environmentId, projectId: owner.id }} />
      </RegistryContext.Provider>,
    );
    await expect.element(screen.getByText(label)).toBeVisible();
    if (error) {
      await screen.getByRole("button", { name: "Retry catch-up" }).click();
      expect(retry).toHaveBeenCalledOnce();
    }
  },
);

it("shows an automation count once the scoped task list is known", async () => {
  const owner = project("automation");
  const { registry, detailSubscription } = setup([], [owner]);
  using _detail = detailSubscription;
  const tasks = Atom.make<AsyncResult.AsyncResult<ScheduledTaskListResult, never>>(
    AsyncResult.initial(true),
  );
  using _tasks = vi.spyOn(serverEnvironment, "scheduledTasksLive").mockReturnValue(tasks);
  const phase = Atom.make<"connected" | "offline">("connected");
  using _phase = vi.spyOn(environmentPresentations, "connectionPhaseAtom").mockReturnValue(phase);
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceSpace projectRef={{ environmentId: owner.environmentId, projectId: owner.id }} />
    </RegistryContext.Provider>,
  );
  await expect
    .element(screen.getByRole("button", { name: "Automations", exact: true }))
    .toBeVisible();
  const task = {
    id: ScheduledTaskId.make("release-reminder"),
    title: "Release reminder",
    prompt: "Check the release calendar",
    enabled: true,
    schedule: { type: "interval", everyMs: 60_000 },
    projectId: owner.id,
    threadId: null,
    workspaceStrategy: { type: "root" },
    modelSelection: shell("Example", owner).source.modelSelection,
    runtimeMode: shell("Example", owner).source.runtimeMode,
    interactionMode: shell("Example", owner).source.interactionMode,
    createdBy: "user",
    creationSource: "web",
    createdAt: fixtureTime,
    updatedAt: fixtureTime,
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
  } satisfies ScheduledTaskListResult["tasks"][number];
  registry.set(
    tasks,
    AsyncResult.success(
      { tasks: [task, { ...task, projectId: project("unrelated").id }] },
      { waiting: true },
    ),
  );
  await screen.getByRole("button", { name: "Automations 1" }).click();
  registry.set(phase, "offline");
  await expect
    .element(screen.getByRole("button", { name: "Automations", exact: true }))
    .toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Release reminder" })).toBeVisible();
});
