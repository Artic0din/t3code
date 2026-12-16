import { setup } from "./workspaceDashboard.browser-fixtures";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type EnvironmentConnectionPhase,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import {
  GitRefName,
  MessageId,
  OrchestrationV2ThreadBoundedSnapshot,
  RunId,
  ScheduledTaskId,
  ThreadId,
  type OrchestrationV2Run,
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
import * as Schema from "effect/Schema";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../test/render";

import { fixtureTime, local, project, remote, shell, summary } from "./fixtures.test-support";

import { makeThreadProjectionFixture } from "../test-fixtures";

const { WorkspaceSpaces } = await import("./WorkspaceSpaces");
const { everyChatListKnownAtom } = await import("./everyChatListKnown");
const { WorkspaceSpace } = await import("./WorkspaceSpace");
const { LeadCatchUp } = await import("./spaceResources");
const { environmentThreadShells, olderSettledThreads, threadEnvironment, threadFamilies } =
  await import("../state/threads");
const { environmentShell, liveShellEnvironmentIdsAtom } = await import("../state/shell");
const { environmentSession } = await import("../state/session");
const { environmentCatalog } = await import("../connection/catalog");
const { serverEnvironment } = await import("../state/server");
const { environmentPresentations } = await import("../state/presentation");

/** A Space over T3's own thread list and chat reader, given what its one machine's server sends. */
function connectedSpace(
  owner: ReturnType<typeof project>,
  threads: readonly ReturnType<typeof shell>[],
  {
    generation = 1,
    older = 0,
    phase = "connected",
  }: { generation?: number; older?: number; phase?: SupervisorConnectionState["phase"] } = {},
) {
  const { state, detailSubscription } = setup([], [owner]);
  state.useThreads.mockImplementation(function useThreads() {
    return useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  });
  const target = new PrimaryConnectionTarget({
    environmentId: local,
    label: "Local",
    httpBaseUrl: window.location.origin,
    wsBaseUrl: window.location.origin.replace(/^http/, "ws"),
  });
  const prepared: PreparedConnection = {
    environmentId: local,
    label: target.label,
    httpBaseUrl: target.httpBaseUrl,
    socketUrl: target.wsBaseUrl,
    httpAuthorization: null,
    target,
  };
  const entries = new Map([[local, { target, profile: Option.none(), enabled: true }]]);
  const shellState: EnvironmentShellState = {
    ...EMPTY_SHELL_STATE,
    status: generation === 0 ? "cached" : "live",
    generation,
    snapshot: Option.some({
      schemaVersion: 1,
      snapshotSequence: 42,
      projects: [],
      threads: threads.map(({ source }) => source),
      archivedThreads: [],
      olderSettled: {
        before: fixtureTime,
        asOfSequence: 42,
        counts: [{ projectId: owner.id, count: older }],
      },
    }),
  };
  const connection: SupervisorConnectionState = { ...AVAILABLE_CONNECTION_STATE, phase };
  // Each is a stream from the machine. Everything T3 derives from them runs for real.
  const streams: [Atom.Atom<unknown>, unknown][] = [
    [environmentCatalog.catalogAtom, { isReady: true, entries }],
    [environmentCatalog.stateAtom(local), connection],
    [environmentSession.preparedConnectionAtom(local), Option.some(prepared)],
    [environmentShell.stateAtom(local), shellState],
  ];
  const registry = AtomRegistry.make({
    initialValues: streams.map(([atom, value]) => [
      atom,
      AsyncResult.success(value),
      { skipInitialRun: true },
    ]),
  });
  for (const [atom] of streams) registry.mount(atom);
  const ui = (
    <RegistryContext.Provider value={registry}>
      <WorkspaceSpace projectRef={{ environmentId: owner.environmentId, projectId: owner.id }} />
    </RegistryContext.Provider>
  );
  return { registry, ui, detailSubscription };
}

const encodeSnapshot = Schema.encodeSync(OrchestrationV2ThreadBoundedSnapshot);

/** What the server sends for a chat whose newest turns hold one attachment. */
function boundedSnapshot(threadId: ThreadId, name: string, hasMoreHistory = true) {
  const when = DateTime.makeUnsafe(fixtureTime);
  const projection = makeThreadProjectionFixture();
  return encodeSnapshot({
    snapshotSequence: 42,
    projection: {
      ...projection,
      thread: { ...projection.thread, id: threadId },
      messages: [
        {
          id: MessageId.make(`${threadId}-prompt`),
          threadId,
          runId: null,
          nodeId: null,
          role: "user",
          createdBy: "user",
          creationSource: "web",
          text: "",
          attachments: [
            { type: "file", id: threadId, name, mimeType: "application/pdf", sizeBytes: 12 },
          ],
          streaming: false,
          createdAt: when,
          updatedAt: when,
        },
      ],
    },
    historyCursor: hasMoreHistory ? "older" : null,
    hasMoreHistory,
    latestLocalTurnOrdinal: 11,
  });
}

const handoffPR = [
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
] as const;

it.each(["idle subagents omitted", "offline delegate"])(
  "marks the PR count as partial with no older chats but %s",
  async (reason) => {
    const owner = project("local-lead", local, "Atlas");
    const other = project("delegate", remote, "Borealis");
    const trimmed = reason === "idle subagents omitted";
    // An ordinary chat can also have an idle child missing from the snapshot.
    const lead = shell(trimmed ? "Plan" : "Atlas lead", owner, {
      pinnedAt: trimmed ? null : DateTime.makeUnsafe(fixtureTime),
      pullRequests: trimmed ? handoffPR : [],
    });
    const child = shell("Publish", other, {
      delegatedFrom: { environmentId: local, threadId: lead.id, title: lead.title },
      pullRequests: handoffPR,
    });
    const { detailSubscription } = setup(trimmed ? [lead] : [lead, child], [owner, other]);
    using _detail = detailSubscription;
    const registry = AtomRegistry.make({
      initialValues: [
        [liveShellEnvironmentIdsAtom, new Set([local]), { skipInitialRun: true }],
        [
          environmentPresentations.serverConfigsAtom,
          new Map([[local, { shellThreadFamilies: trimmed }]]),
          { skipInitialRun: true },
        ],
      ],
    });
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <WorkspaceSpaces />
      </RegistryContext.Provider>,
    );
    const row = screen.getByRole("link", { name: /Atlas/ });
    await expect.element(row).toBeVisible();
    expect(row.getByText("1+", { exact: true }).elements()).toHaveLength(1);
  },
);

it("marks only the filtered Space as incomplete without revealing the hidden PR", async () => {
  const owner = project("filtered", local, "Atlas");
  const other = project("other", local, "Borealis");
  const hidden = shell("Internal chat", owner, { tags: ["internal"], pullRequests: handoffPR });
  const ref = { environmentId: local, threadId: hidden.id };
  const { detailSubscription } = setup([], [owner, other]);
  using _detail = detailSubscription;
  const registry = AtomRegistry.make({
    initialValues: [
      [liveShellEnvironmentIdsAtom, new Set([local]), { skipInitialRun: true }],
      [
        environmentThreadShells.hiddenThreadKeysAtom,
        new Set([threadKey(ref)]),
        { skipInitialRun: true },
      ],
      [environmentThreadShells.quietThreadShellAtom(ref), hidden, { skipInitialRun: true }],
    ],
  });
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceSpaces />
    </RegistryContext.Provider>,
  );
  const filtered = screen.getByRole("link", { name: /Atlas/ });
  await expect.element(filtered).toBeVisible();
  expect(filtered.getByText("?", { exact: true }).elements()).toHaveLength(1);
  const unfiltered = screen.getByRole("link", { name: /Borealis/ });
  expect(unfiltered.getByText("–", { exact: true }).elements()).toHaveLength(1);
});

it("distinguishes incomplete Needs me results from loading, with and without matches", async () => {
  const owner = project("waiting", local, "Atlas");
  const waiting = shell("Can I continue?", owner, {
    pendingRuntimeRequest: summary("ok", "command"),
  });
  const { detailSubscription } = setup([waiting], [owner]);
  using _detail = detailSubscription;
  const registry = AtomRegistry.make({
    initialValues: [[everyChatListKnownAtom, false, { skipInitialRun: true }]],
  });
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceSpaces />
    </RegistryContext.Provider>,
  );
  await screen.getByRole("button", { name: /^Needs me/ }).click();
  const warning = screen.getByText("Some sources haven’t been checked yet.");
  await expect.element(screen.getByText("1 waiting")).toBeVisible();
  await expect.element(warning).toBeVisible();
  await screen.getByRole("searchbox").fill("Borealis");
  await expect.element(warning).toBeVisible();
  await expect.element(screen.getByText("Checking spaces…")).not.toBeInTheDocument();
});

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
    const lead = shell("Atlas lead", owner, {
      status: "running",
      latestRunId: RunId.make("current"),
    });
    const peer = shell("Update the logo", owner);
    const { registry, detailSubscription, state } = setup([lead, peer], [owner]);
    using _detail = detailSubscription;
    const when = DateTime.makeUnsafe(fixtureTime);
    const message = {
      id: MessageId.make("reply"),
      threadId: lead.id,
      runId: RunId.make(source === "cached" ? "done" : "before-this-snapshot"),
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
    const run = (id: string, status: OrchestrationV2Run["status"]): OrchestrationV2Run => ({
      id: RunId.make(id),
      threadId: lead.id,
      ordinal: 1,
      providerInstanceId: lead.source.providerInstanceId,
      modelSelection: lead.source.modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make("prompt"),
      rootNodeId: null,
      activeAttemptId: null,
      status,
      requestedAt: when,
      startedAt: when,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    });
    const projection = {
      ...makeThreadProjectionFixture(),
      runs: [run("done", "completed"), run("stopped", "interrupted"), run("current", "running")],
    };
    const unfinished = [
      { ...message, id: MessageId.make("stopped"), runId: RunId.make("stopped") },
      { ...message, id: MessageId.make("note"), runId: RunId.make("current") },
    ].map((entry) => ({ ...entry, text: "Unfinished reply" }));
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
        messages: [message, prompt, inherited, ...unfinished],
      }),
    };
    const initial: EnvironmentThreadState =
      source === "cached"
        ? known
        : {
            ...known,
            data: Option.some({
              ...projection,
              messages: [prompt, inherited, ...unfinished],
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
    await expect.element(screen.getByText("Working", { exact: true })).toBeVisible();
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

it("S4: leaves the count off Files when no chat holds one and the feed has none connected", async () => {
  const owner = project("unknown");
  const { registry, detailSubscription } = setup([], [owner]);
  using _detail = detailSubscription;
  using env = new DisposableStack();
  vi.stubEnv("VITE_WORKSPACE_SPACE_FEED_PATH", "/__space-test-feed");
  env.defer(() => void vi.unstubAllEnvs());
  // The server's answer for a Space it does not know.
  using _fetch = vi.spyOn(window, "fetch").mockImplementation(async (input) => {
    const url = new URL(String(input), window.location.origin);
    if (url.pathname !== "/__space-test-feed") return new Response(null, { status: 404 });
    return Response.json({
      project: {
        environmentId: url.searchParams.get("environmentId"),
        projectId: url.searchParams.get("projectId"),
      },
      files: [],
      meetings: [],
      notConnected: ["files", "meetings"],
    });
  });
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceSpace projectRef={{ environmentId: owner.environmentId, projectId: owner.id }} />
    </RegistryContext.Provider>,
  );
  const tabs = screen.getByRole("navigation", { name: "Space sections" });
  await tabs.getByRole("button", { name: /^Files/ }).click();
  await expect.element(screen.getByText("Not connected", { exact: true })).toBeVisible();
  await expect.element(tabs.getByRole("button", { name: "Files", exact: true })).toBeVisible();
});

it("S4: keeps an open Space's feed counts fresh on every tab, reading its address once a minute", async () => {
  const owner = project("fresh", local, "Fresh");
  const lead = shell("Fresh lead", owner);
  const { registry, detailSubscription } = setup([lead], [owner]);
  using _detail = detailSubscription;
  using env = new DisposableStack();
  vi.stubEnv("VITE_WORKSPACE_SPACE_FEED_PATH", "/__space-test-feed");
  env.defer(() => void vi.unstubAllEnvs());
  let meetings: unknown[] = [];
  const clockSet = Promise.withResolvers<void>();
  using fetch = vi.spyOn(window, "fetch").mockImplementation(async (input) => {
    const url = new URL(String(input), window.location.origin);
    if (url.pathname !== "/__space-test-feed") return new Response(null, { status: 404 });
    await clockSet.promise;
    return Response.json({
      project: {
        environmentId: url.searchParams.get("environmentId"),
        projectId: url.searchParams.get("projectId"),
      },
      files: [],
      meetings,
      catchUp: { text: "The plan is agreed.", updatedAt: new Date().toISOString() },
    });
  });
  const reads = () =>
    fetch.mock.calls.filter(([input]) => String(input).includes("/__space-test-feed")).length;
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceSpace projectRef={{ environmentId: owner.environmentId, projectId: owner.id }} />
    </RegistryContext.Provider>,
  );
  // The first read waits for the clock, so the minute it schedules runs on it.
  using _clock = fakeTimers({ shouldAdvanceTime: true });
  clockSet.resolve();
  const tabs = screen.getByRole("navigation", { name: "Space sections" });
  // The lead's catch-up comes from the same address, which is read once.
  await expect.element(screen.getByText("The plan is agreed.")).toBeVisible();
  await expect.element(tabs.getByRole("button", { name: "Meetings 0" })).toBeVisible();
  expect(reads()).toBe(1);
  await tabs.getByRole("button", { name: /^Meetings/ }).click();
  await tabs.getByRole("button", { name: /^Chats/ }).click();
  meetings = [
    {
      id: "kickoff",
      title: "Kickoff",
      heldAt: "2026-02-01T10:00:00.000Z",
      recap: "Agreed the plan.",
      decisions: [],
    },
  ];
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  await expect.element(tabs.getByRole("button", { name: "Meetings 1" })).toBeVisible();
  expect(reads()).toBe(2);
});

it.each([
  ["both copies' feeds answer", false],
  ["only the lead's feed answers", true],
])("S5: shows the lead's own catch-up when %s", async (_case, otherFails) => {
  const repositoryIdentity = {
    canonicalKey: "github.com/example/app",
    rootPath: "/workspace/app",
    locator: {
      source: "git-remote" as const,
      remoteName: "origin",
      remoteUrl: "https://github.com/example/app.git",
    },
  };
  const here = { ...project("here", local, "App"), repositoryIdentity };
  const there = { ...project("there", remote, "App"), repositoryIdentity };
  // The lead is on the second machine.
  const lead = shell("App lead", there);
  const { registry, detailSubscription } = setup([lead], [here, there]);
  using _detail = detailSubscription;
  using env = new DisposableStack();
  vi.stubEnv("VITE_WORKSPACE_SPACE_FEED_PATH", "/__space-test-feed");
  env.defer(() => void vi.unstubAllEnvs());
  using _fetch = vi.spyOn(window, "fetch").mockImplementation(async (input) => {
    const url = new URL(String(input), window.location.origin);
    if (url.pathname !== "/__space-test-feed") return new Response(null, { status: 404 });
    const environmentId = url.searchParams.get("environmentId");
    if (environmentId === local && otherFails) return new Response(null, { status: 503 });
    return Response.json({
      project: { environmentId, projectId: url.searchParams.get("projectId") },
      files: [],
      meetings: [],
      catchUp: {
        text: environmentId === remote ? "The lead's catch-up." : "Another chat's catch-up.",
        updatedAt: new Date().toISOString(),
      },
    });
  });
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceSpace projectRef={{ environmentId: here.environmentId, projectId: here.id }} />
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByText("The lead's catch-up.")).toBeVisible();
  await expect.element(screen.getByText("Another chat's catch-up.")).not.toBeInTheDocument();
});

it("S14: keeps a replaced lead's files, PRs and finished chats across a reload", async () => {
  const owner = project("rollover", local, "Atlas");
  const when = DateTime.makeUnsafe(fixtureTime);
  const later = DateTime.makeUnsafe("2026-02-01T00:00:00.000Z");
  const lead = shell("Release planning", owner, {
    id: ThreadId.make("retiring-lead"),
    pinnedAt: when,
    latestUserMessageAt: when,
    pullRequests: handoffPR,
  });
  {
    const { ui, detailSubscription } = connectedSpace(owner, [lead]);
    using _detail = detailSubscription;
    await using screen = await render(ui);
    await expect
      .element(screen.getByRole("link", { name: "Open lead chat" }))
      .toHaveAttribute("href", `/${local}/retiring-lead`);
  }

  // The machine now sends only the new lead, and leaves out the settled one and its idle subagent.
  const next = shell("Atlas lead", owner, { id: ThreadId.make("new-lead"), createdAt: later });
  const retired = { ...lead.source, pinnedAt: null, settledAt: later, updatedAt: later };
  const child = shell("Prepare the handoff", owner, {
    id: ThreadId.make("finished-child"),
    latestUserMessageAt: when,
    lineage: { rootThreadId: lead.id, parentThreadId: lead.id, relationshipToParent: "subagent" },
  });
  const family = { snapshotSequence: 42, threads: [retired, child.source] };
  const families = Atom.make([family]);
  const pages = Atom.make<OlderSettledPages>({ reads: [], frontier: null, status: "pending" });
  using older = vi.spyOn(olderSettledThreads, "pagesAtom").mockReturnValue(pages);
  using _rows = vi
    .spyOn(olderSettledThreads, "pageRowsAtom")
    .mockReturnValue(Atom.map(pages, ({ reads }) => reads));
  using _family = vi
    .spyOn(threadFamilies, "familyAtom")
    .mockReturnValue(Atom.make(AsyncResult.success(family)));
  using _mount = vi
    .spyOn(threadFamilies, "mount")
    .mockImplementation((registry, environmentId, threadId) =>
      threadFamilies.mountRows(
        registry,
        environmentId,
        threadId,
        threadId === lead.id ? families : Atom.make([]),
      ),
    );
  const removing = Atom.make(new Set<ThreadId>());
  using _removing = vi.spyOn(threadEnvironment, "pendingRemovalIdsAtom").mockReturnValue(removing);
  using read = vi.spyOn(window, "fetch").mockImplementation(async (input) => {
    const url = new URL(String(input), window.location.origin);
    if (!/\/threads\/[^/]+\/bounded$/.test(url.pathname))
      return new Response(null, { status: 404 });
    const threadId = url.pathname.includes(child.id) ? child.id : lead.id;
    return Response.json(
      boundedSnapshot(threadId, threadId === child.id ? "handoff.pdf" : "plan.pdf"),
    );
  });
  const reads = () =>
    read.mock.calls.filter(([input]) => String(input).includes("/bounded")).length;
  using _full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
  });
  const { registry, ui, detailSubscription } = connectedSpace(owner, [next], {
    generation: 2,
    older: 1,
  });
  using _detail = detailSubscription;
  await using screen = await render(ui);
  await expect
    .element(screen.getByRole("link", { name: "Open lead chat" }))
    .toHaveAttribute("href", `/${local}/new-lead`);
  expect(older).not.toHaveBeenCalled();

  const files = screen.getByRole("button", { name: "Files", exact: true });
  await files.click();
  await expect.element(screen.getByText("Loading files…")).toBeVisible();
  registry.set(pages, {
    reads: [{ threads: [retired], snapshotSequence: 42 }],
    frontier: null,
    status: "ready",
  });
  await expect.element(screen.getByRole("button", { name: "handoff.pdf" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "plan.pdf" })).toBeVisible();
  await expect.element(screen.getByText("Some files aren't listed.")).toBeVisible();
  await expect.element(files).toBeVisible();
  expect(reads()).toBe(2);

  await screen.getByRole("button", { name: /^PRs/ }).click();
  await expect
    .element(screen.getByRole("link", { name: /Publish the handoff.*Checks pending/ }))
    .toBeVisible();
  await screen.getByRole("button", { name: /^Chats/ }).click();
  await expect.element(screen.getByRole("link", { name: /Prepare the handoff/ })).toBeVisible();
  await screen.getByRole("button", { name: "Earlier leads 1" }).click();
  await expect.element(screen.getByRole("link", { name: /Release planning/ })).toBeVisible();

  await files.click();
  await expect.element(screen.getByRole("button", { name: "handoff.pdf" })).toBeVisible();
  expect(reads()).toBe(2);

  // Deleting an older chat hides it at once, and a refused delete brings it back.
  registry.set(removing, new Set([lead.id]));
  await expect.element(screen.getByRole("button", { name: "plan.pdf" })).not.toBeInTheDocument();
  registry.set(removing, new Set());
  await expect.element(screen.getByRole("button", { name: "plan.pdf" })).toBeVisible();

  // A chat's files stay while it is read again after new activity.
  read.mockReturnValue(Promise.withResolvers<Response>().promise);
  const active = { ...child.source, latestRunCompletedAt: later };
  registry.set(families, [{ ...family, threads: [retired, active] }]);
  await expect.element(screen.getByText("Loading files…")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "handoff.pdf" })).toBeVisible();
});

it.each([
  ["connected", "Loading files…", "Loading older chats…"],
  [
    "offline",
    "Files are offline on another machine.",
    "Older chats are offline on another machine.",
  ],
] as const)(
  "reports older chats it has not read on a machine that is %s",
  async (phase, files, chats) => {
    const owner = project("older", local, "Older");
    const { ui, detailSubscription } = connectedSpace(owner, [], {
      generation: 0,
      older: 2,
      phase,
    });
    using _detail = detailSubscription;
    await using screen = await render(ui);
    for (const [tab, notice, none] of [
      ["Files", files, "No files yet."],
      ["Chats", chats, "No active chats"],
      ["PRs", chats, "No open pull requests"],
    ] as const) {
      await screen.getByRole("button", { name: tab, exact: true }).click();
      await expect.element(screen.getByText(notice)).toBeVisible();
      await expect.element(screen.getByText(none)).not.toBeInTheDocument();
    }
  },
);

it("leaves the count off earlier leads until older chats are read", async () => {
  const owner = project("older", local, "Older");
  const lead = shell("Older lead", owner, { id: ThreadId.make("next") });
  const old = shell("Older lead", owner, {
    id: ThreadId.make("old"),
    createdAt: DateTime.makeUnsafe("2025-01-01T00:00:00.000Z"),
  });
  const { ui, detailSubscription } = connectedSpace(owner, [lead, old], {
    generation: 0,
    older: 2,
  });
  using _detail = detailSubscription;
  await using screen = await render(ui);
  await screen.getByRole("button", { name: "Chats", exact: true }).click();
  await expect
    .element(screen.getByRole("button", { name: "Earlier leads", exact: true }))
    .toBeVisible();
});

it("reads the files of a Space's newest chats only", async () => {
  const owner = project("large", local, "Large");
  const day = (index: number) => DateTime.makeUnsafe(Date.UTC(2026, 0, 1 + index));
  const chats = Array.from({ length: 41 }, (_, index) =>
    shell(`chat-${index}`, owner, { latestUserMessageAt: day(index), updatedAt: day(index) }),
  );
  const read = new Set<string>();
  using _fetch = vi.spyOn(window, "fetch").mockImplementation(async (input) => {
    const id = /threads\/([^/]+)\/bounded/.exec(String(input))?.[1];
    if (id === undefined) return new Response(null, { status: 404 });
    read.add(id);
    return Response.json(boundedSnapshot(ThreadId.make(id), `${id}.pdf`, false));
  });
  const { ui, detailSubscription } = connectedSpace(owner, chats);
  using _detail = detailSubscription;
  await using screen = await render(ui);
  await screen.getByRole("button", { name: "Files", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Show more files" })).toBeVisible();
  await expect.element(screen.getByText("Loading files…")).not.toBeInTheDocument();
  expect(read).toEqual(new Set(chats.slice(1).map(({ id }) => id)));
  await expect.element(screen.getByText("Some files aren't listed.")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Files", exact: true })).toBeVisible();
});

it("shows a feed's catch-up only when it is newer than the lead's chat", async () => {
  const owner = project("switched", local, "Switched");
  const thread = shell("Switched lead", owner, {
    createdAt: DateTime.makeUnsafe("2026-02-01T00:00:00.000Z"),
  });
  const { registry, detailSubscription } = setup([thread], [owner]);
  using _detail = detailSubscription;
  const catchUp = (updatedAt: string) => (
    <RegistryContext.Provider value={registry}>
      <LeadCatchUp
        lead={{ ref: { environmentId: local, threadId: thread.id }, thread, project: owner }}
        catchUp={{ text: "The release is ready.", updatedAt }}
        needsMe={false}
        link={null}
      />
    </RegistryContext.Provider>
  );
  await using screen = await render(catchUp("2026-02-02T00:00:00.000Z"));
  await expect.element(screen.getByText("The release is ready.")).toBeVisible();
  await screen.rerender(catchUp("2026-01-31T00:00:00.000Z"));
  await expect.element(screen.getByText("The release is ready.")).not.toBeInTheDocument();
});

it.each([
  ["live", "connected", null, "running", "The lead has not replied yet.", "Working"],
  ["live", "connected", null, "waiting", "The lead has not replied yet.", "Waiting on you"],
  ["synchronizing", "connected", null, "completed", "Loading lead history…", null],
  ["live", "connected", "Failed to load", "failed", "Lead history is unavailable.", "Failed"],
  ["cached", "error", null, "completed", "Lead history is offline.", "Offline"],
] as const)(
  "explains missing catch-up for %s detail while %s with error %s and a %s lead",
  async (status, phase, error, leadStatus, label, badge) => {
    const owner = project("catch-up", local, "Catch-up");
    const lead = shell("Catch-up lead", owner, {
      status: leadStatus,
      latestRunId: RunId.make("run"),
      ...(leadStatus === "waiting"
        ? { pendingRuntimeRequest: summary("question", "user_input") }
        : {}),
    });
    const { registry, detailSubscription, state } = setup([lead], [owner]);
    using _detail = detailSubscription;
    using _phase = vi
      .spyOn(environmentPresentations, "connectionPhaseAtom")
      .mockReturnValue(Atom.make<EnvironmentConnectionPhase>(phase));
    // T3's thread feed never ends, so its result stays `waiting` for as long as it is open.
    state.detailStream.mockReturnValue(
      Atom.make(
        AsyncResult.success<EnvironmentThreadState>(
          {
            ...EMPTY_ENVIRONMENT_THREAD_STATE,
            status,
            history: {
              ...EMPTY_ENVIRONMENT_THREAD_STATE.history,
              error,
              historyCursor: error ? "next" : null,
            },
          },
          { waiting: true },
        ),
      ),
    );
    using loadEarlier = vi
      .spyOn(threadEnvironment.loadEarlierHistory, "run")
      .mockReturnValue(Effect.succeed({ _tag: "loaded" }));
    using reconnect = vi.spyOn(environmentCatalog.retryNow, "run").mockReturnValue(Effect.void);
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <WorkspaceSpace projectRef={{ environmentId: owner.environmentId, projectId: owner.id }} />
      </RegistryContext.Provider>,
    );
    await expect.element(screen.getByText(label)).toBeVisible();
    if (badge) await expect.element(screen.getByText(badge, { exact: true })).toBeVisible();
    const retry = screen.getByRole("button", { name: "Retry catch-up" });
    if (error || phase === "error") {
      await retry.click();
      expect(error ? loadEarlier : reconnect).toHaveBeenCalledOnce();
    } else {
      await expect.element(retry).not.toBeInTheDocument();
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
    sendMode: "queue",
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
