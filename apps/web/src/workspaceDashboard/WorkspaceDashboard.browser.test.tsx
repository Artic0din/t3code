import type {
  PendingThreadRequests,
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { RuntimeRequestId, type ScopedThreadRef } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { RegistryContext } from "@effect/atom-react";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";
import { Route } from "../routes/_chat.index";
import { environmentThreadDetails, threadEnvironment } from "../state/threads";
import {
  backgroundWait,
  fixtureTime,
  local,
  project,
  remote,
  shell,
  summary,
} from "./fixtures.test-support";
import { WorkspaceSpace } from "./WorkspaceDashboard";

const state = vi.hoisted(() => ({
  threads: [] as readonly EnvironmentThreadShell[],
  projects: [] as readonly EnvironmentProject[],
  approve: vi.fn(),
  answer: vi.fn(),
  openDraft: vi.fn(),
}));

vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  useVisibleThreadShells: () => state.threads,
  useProjects: () => state.projects,
  useAllEnvironmentShellsBootstrapped: () => true,
  readProject: () => state.projects[0] ?? null,
}));
vi.mock("../state/environments", async (original) => ({
  ...(await original<typeof import("../state/environments")>()),
  useEnvironments: () => ({ isReady: true, environments: [] }),
}));
vi.mock("../state/session", async (original) => ({
  ...(await original<typeof import("../state/session")>()),
  useEnvironmentScope: () => true,
}));
vi.mock("../state/use-orchestration-command", () => ({
  useOrchestrationCommand: (command: unknown) =>
    command === threadEnvironment.respondToApproval ? state.approve : state.answer,
}));
vi.mock("../hooks/useHandleNewThread", () => ({ useNewThreadHandler: () => state.openDraft }));
vi.mock("../hooks/useThreadActions", () => ({
  useThreadActions: () => ({ snoozeThread: vi.fn() }),
}));
vi.mock("../components/ProjectFavicon", () => ({ ProjectFavicon: () => null }));
vi.mock("../components/NoProjectsHero", () => ({ NoProjectsHero: () => null }));
vi.mock("../components/HostedEmptyState", () => ({ HostedEmptyState: () => null }));

function setup(
  threads: readonly EnvironmentThreadShell[],
  projects: readonly EnvironmentProject[],
) {
  const atoms = new Map<string, Atom.Writable<PendingThreadRequests | null>>();
  const subscribed = new Set<string>();
  const sources = new Map<string, Atom.Atom<PendingThreadRequests | null>>();
  const registry = AtomRegistry.make();
  const detail = (ref: ScopedThreadRef) => {
    const key = threadKey(ref);
    let existing = atoms.get(key);
    if (!existing) {
      existing = Atom.make<PendingThreadRequests | null>(null).pipe(Atom.keepAlive);
      atoms.set(key, existing);
    }
    return existing;
  };
  state.threads = threads;
  state.projects = projects;
  const detailSubscription = vi
    .spyOn(environmentThreadDetails, "pendingRequestsAtom")
    .mockImplementation((ref) => {
      const key = threadKey(ref);
      const known = sources.get(key);
      if (known) return known;
      const data = detail(ref);
      const source = Atom.make((get) => {
        subscribed.add(key);
        return get(data);
      });
      sources.set(key, source);
      return source;
    });
  state.approve.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.answer.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.openDraft.mockReset().mockResolvedValue({ draftId: "draft", threadId: "new" });
  return { detail, subscribed, registry, detailSubscription };
}

function approval(id: string, options: Partial<ThreadPendingApproval> = {}): ThreadPendingApproval {
  return {
    requestId: RuntimeRequestId.make(id),
    requestKind: "command",
    createdAt: fixtureTime,
    detail: "Run the type check",
    responseCapability: "live",
    ...options,
  };
}

const question: ThreadPendingUserInput = {
  requestId: RuntimeRequestId.make("ask"),
  createdAt: fixtureTime,
  responseCapability: "live",
  dismissible: false,
  questions: [
    {
      id: "editor",
      header: "Editor",
      question: "Which editor should open?",
      multiSelect: false,
      allowCustomAnswer: false,
      options: [{ label: "Zed", value: "zed", description: "Zed" }],
    },
    {
      id: "path",
      header: "Path",
      question: "Where should it open?",
      multiSelect: false,
      allowCustomAnswer: true,
      options: [{ label: "Project root", description: "Open the project root" }],
    },
  ],
};

function homeRouteContext() {
  return vi.spyOn(Route, "useRouteContext").mockReturnValue({
    authGateState: { status: "authenticated" },
  } as ReturnType<typeof Route.useRouteContext>);
}

const Home = Route.options.component!;

it("only subscribes to the three eligible requests in a 50-thread workspace", async () => {
  const own = project("local");
  const other = project("remote", remote);
  const command = shell("Inspect permission", own, {
    pendingRuntimeRequest: summary("approve", "command"),
  });
  const sameId = shell("Pick editor", other, {
    id: command.id,
    pendingRuntimeRequest: summary("ask", "user_input"),
  });
  const file = shell("Review edit", other, {
    pendingRuntimeRequest: summary("file", "file-change"),
  });
  const { detail, registry, subscribed, detailSubscription } = setup(
    [
      command,
      sameId,
      file,
      backgroundWait(own),
      shell("Reconnect account", own, {
        pendingRuntimeRequest: summary("refresh", "auth_refresh"),
      }),
      shell("Provide secret", other, {
        pendingRuntimeRequest: summary("secret", "user_input", { userOnly: true }),
      }),
      ...Array.from({ length: 44 }, (_, index) => shell("Ordinary chat " + index, own)),
    ],
    [own, other],
  );
  using _detail = detailSubscription;
  using _context = homeRouteContext();
  const commandRef = { environmentId: local, threadId: command.id };
  const sameRef = { environmentId: remote, threadId: sameId.id };
  const fileRef = { environmentId: remote, threadId: file.id };
  registry.set(detail(commandRef), { approvals: [approval("approve")], userInputs: [] });
  registry.set(detail(sameRef), { approvals: [], userInputs: [question] });
  registry.set(detail(fileRef), { approvals: [approval("file")], userInputs: [] });

  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <Home />
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByText("3 things are ready for you.")).toBeVisible();
  expect([...subscribed].toSorted()).toEqual(
    [commandRef, sameRef, fileRef].map(threadKey).toSorted(),
  );
  expect(screen.getByRole("article").all()).toHaveLength(3);
  await expect
    .element(screen.getByRole("button", { name: "Approve", exact: true }).first())
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Zed" })).toBeVisible();
  expect(state.openDraft).not.toHaveBeenCalled();
  state.openDraft.mockResolvedValueOnce(null);
  const composer = screen.getByRole("textbox", { name: "Ask Friday anything…" });
  await composer.fill("Review the notes");
  await screen.getByRole("button", { name: "Open Friday draft" }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Couldn’t start a new thread");
  await expect.element(composer).toHaveValue("Review the notes");
  await screen.getByRole("button", { name: "Open Friday draft" }).click();
  expect(state.openDraft).toHaveBeenCalledWith(
    { environmentId: own.environmentId, projectId: own.id },
    { prompt: "Review the notes" },
  );
});

it("attaches Finder file copies without pasting their name and reports an incomplete image", async () => {
  const own = project("clipboard");
  const { registry, detailSubscription } = setup([], [own]);
  using _detail = detailSubscription;
  using _context = homeRouteContext();
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <Home />
    </RegistryContext.Provider>,
  );
  const editor = screen.getByRole("textbox", { name: "Ask Friday anything…" });
  const copied = new DataTransfer();
  copied.setData("text/plain", "notes.txt");
  copied.items.add(new File(["notes"], "notes.txt", { type: "text/plain" }));
  const paste = new ClipboardEvent("paste", {
    clipboardData: copied,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    editor.element().dispatchEvent(paste);
  });
  expect(paste.defaultPrevented).toBe(true);
  await expect.element(editor).toHaveValue("");
  await expect.element(screen.getByRole("button", { name: "Remove notes.txt" })).toBeVisible();
  const unfinished = new DataTransfer();
  unfinished.items.add(new File([], "phone.png", { type: "image/png" }));
  await act(async () => {
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: unfinished, bubbles: true, cancelable: true }),
      );
  });
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The pasted image has not finished copying. Paste again in a moment.");
  await expect
    .element(screen.getByRole("button", { name: "Remove phone.png" }))
    .not.toBeInTheDocument();
});

it("keeps a failed approval actionable and resets sent state for the next request on the same thread", async () => {
  const own = project("local");
  const ref = { environmentId: local, projectId: own.id };
  const thread = shell("Review command", own, {
    pendingRuntimeRequest: summary("specific", "command"),
  });
  const threadRef = { environmentId: local, threadId: thread.id };
  const { registry, detail, detailSubscription } = setup([thread], [own]);
  using _detail = detailSubscription;
  const atom = detail(threadRef);
  registry.set(atom, {
    approvals: [
      approval("specific", {
        reason: "Validates the reminder scheduler against a fixed clock.",
        options: [
          { decision: "accept", label: "Run once" },
          { decision: "decline", label: "Do not run" },
        ],
      }),
    ],
    userInputs: [],
  });
  state.approve.mockResolvedValueOnce(
    AsyncResult.failure(Cause.fail(new Error("Approval refused"))),
  );
  const view = () => (
    <RegistryContext.Provider value={registry}>
      <WorkspaceSpace projectRef={ref} />
    </RegistryContext.Provider>
  );
  await using screen = await render(view());
  await expect
    .element(screen.getByText("Validates the reminder scheduler against a fixed clock."))
    .toBeVisible();
  const once = screen.getByRole("button", { name: "Run once" });
  await expect.element(screen.getByRole("button", { name: "Do not run" })).toBeVisible();
  expect(screen.getByRole("button", { name: "More approval options" }).all()).toHaveLength(0);
  await once.click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Approval refused");
  await once.click();
  await expect.element(screen.getByRole("status")).toHaveTextContent("Sent");
  expect(state.approve).toHaveBeenCalledWith({
    environmentId: local,
    input: { threadId: thread.id, requestId: "specific", decision: "accept" },
  });

  await act(() => registry.set(atom, { approvals: [approval("fallback")], userInputs: [] }));
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Approve", exact: true }))
    .not.toBeInTheDocument();
  state.threads = [
    {
      ...thread,
      source: { ...thread.source, pendingRuntimeRequest: summary("fallback", "command") },
    },
  ];
  await screen.rerender(view());
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeEnabled();
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Always allow this session" }).all()).toHaveLength(0);
});

it("submits provider option values and custom text together, then leaves a non-resumable question in chat", async () => {
  const own = project("local");
  const ref = { environmentId: local, projectId: own.id };
  const pending = shell("Choose an editor", own, {
    pendingRuntimeRequest: summary("ask", "user_input"),
  });
  const closed = shell("Old question", own, {
    pendingRuntimeRequest: summary("closed", "user_input"),
  });
  const { registry, detail, detailSubscription } = setup([pending, closed], [own]);
  using _detail = detailSubscription;
  registry.set(detail({ environmentId: local, threadId: pending.id }), {
    approvals: [],
    userInputs: [question],
  });
  registry.set(detail({ environmentId: local, threadId: closed.id }), {
    approvals: [],
    userInputs: [
      {
        ...question,
        requestId: RuntimeRequestId.make("closed"),
        responseCapability: "not_resumable",
      },
    ],
  });
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceSpace projectRef={ref} />
    </RegistryContext.Provider>,
  );
  const old = screen.getByRole("article").filter({ hasText: "Old question" });
  await expect
    .element(old.getByRole("link", { name: "Open chat" }))
    .toHaveAttribute("href", "/local/Old%20question");
  expect(old.getByRole("button", { name: "Send" }).all()).toHaveLength(0);
  expect(screen.getByText("Zed", { exact: true }).all()).toHaveLength(1);
  await screen.getByRole("button", { name: "Zed" }).click();
  await screen.getByRole("button", { name: "Next" }).click();
  await screen.getByRole("button", { name: "Other…" }).click();
  await screen.getByRole("textbox", { name: "Your answer" }).fill("  ./src  ");
  await screen.getByRole("button", { name: "Send", exact: true }).click();
  await expect.element(screen.getByRole("status")).toHaveTextContent("Sent");
  expect(state.answer).toHaveBeenCalledExactlyOnceWith({
    environmentId: local,
    input: { threadId: pending.id, requestId: "ask", answers: { editor: "zed", path: "./src" } },
  });
});

it("hands off a single supported choice in one tap", async () => {
  const own = project("local");
  const pending = shell("Choose an editor", own, {
    pendingRuntimeRequest: summary("ask", "user_input"),
  });
  const { registry, detail, detailSubscription } = setup([pending], [own]);
  using _detail = detailSubscription;
  using _context = homeRouteContext();
  registry.set(detail({ environmentId: local, threadId: pending.id }), {
    approvals: [],
    userInputs: [{ ...question, questions: question.questions.slice(0, 1) }],
  });
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <Home />
    </RegistryContext.Provider>,
  );
  await screen.getByRole("button", { name: "Zed" }).click();
  expect(state.answer).toHaveBeenCalledExactlyOnceWith({
    environmentId: local,
    input: { threadId: pending.id, requestId: "ask", answers: { editor: "zed" } },
  });
  expect(screen.getByRole("button", { name: "Send", exact: true }).all()).toHaveLength(0);
});
