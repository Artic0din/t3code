import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type ScopedThreadRef,
  type TaskFolder,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useDiffPanelStore } from "../diffPanelStore";
import { browserMiniPlayerSource, usePreviewMiniPlayerStore } from "../previewMiniPlayerStore";
import { useRightPanelStore } from "../rightPanelStore";
import {
  readThreadDetailsExpanded,
  removeThreadDetailsExpanded,
  setThreadDetailsExpanded,
} from "../threadDetailsExpandedStore";

const state = vi.hoisted(() => ({
  serverConfig: { shellThreadFamilies: false, environment: { platform: { os: "linux" } } },
  familyLookupFails: false,
  scopes: new Map<string, Set<string>>(),
  threads: [] as {
    environmentId: EnvironmentId;
    id: ThreadId;
    projectId: ProjectId;
    title: string;
    worktreePath: string | null;
    lineage: {
      parentThreadId: ThreadId | null;
      relationshipToParent: "fork" | "subagent" | null;
      rootThreadId: ThreadId;
      sideChat?: boolean;
    };
    session: { status: "ready" | "stopped" } | null;
    runtime?: null;
    latestTurn: null;
  }[],
  archivedThreads: [] as ReturnType<typeof archivedShell>[],
  projects: [] as { environmentId: EnvironmentId; id: ProjectId; workspaceRoot: string }[],
  archivedProjects: [] as { environmentId: EnvironmentId; id: ProjectId; workspaceRoot: string }[],
  familyThreads: [] as {
    id: ThreadId;
    lineage: {
      parentThreadId: ThreadId | null;
      relationshipToParent?: "fork" | "subagent" | null;
      rootThreadId?: ThreadId;
      sideChat?: boolean;
    };
  }[],
  worktreeThreadIds: [] as ThreadId[],
  occupants: undefined as ((path: string) => ThreadId[] | null) | undefined,
  removalAllowed: true,
  taskFolder: null as TaskFolder | null,
  taskFolderFails: false,
  requests: [] as { action: string; environmentId: string; input: { threadId?: string } }[],
  localEffects: [] as string[],
  confirm: vi.fn<(message: string) => Promise<boolean>>(),
  toasts: [] as string[],
  afterRequest: undefined as ((action: string) => void) | undefined,
  freshArchive: undefined as ReturnType<typeof archivedShell>[] | undefined,
  archivedSnapshotFails: false,
  sessionLookupFails: false,
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  return { ...gt, useMessages: () => gt.mSource };
});
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useCallback: (callback: unknown) => callback,
  useMemo: (factory: () => unknown) => factory(),
  useRef: (current: unknown) => ({ current }),
}));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({
    state: { location: { href: "/" }, matches: [] },
    history: { subscribe: () => () => {} },
    navigate: async () => {},
  }),
}));
vi.mock("../state/session", () => ({
  environmentSession: { sessionStateAtom: "session" },
  readEnvironmentScope: (environmentId: string, scope: string) =>
    state.scopes.get(environmentId)?.has(scope) === true,
  readEnvironmentScopeDenied: (environmentId: string, scope: string) =>
    state.scopes.get(environmentId)?.has(scope) !== true,
}));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand:
    (command: string | { action: string }) =>
    async (request: { environmentId: string; input: { threadId?: string } }) => {
      const action = typeof command === "string" ? command : command.action;
      state.requests.push({ action, ...request });
      const scope =
        action === "removeWorktree" ? AuthSourceControlWriteScope : AuthOrchestrationOperateScope;
      if (!state.scopes.get(request.environmentId)?.has(scope)) {
        return AsyncResult.failure(Cause.fail(new Error("Server denied the request")));
      }
      state.afterRequest?.(action);
      return AsyncResult.success(undefined);
    },
}));
vi.mock("../state/filesystem", () => ({
  filesystemEnvironment: { taskFolder: "taskFolder" },
}));
vi.mock("../state/use-atom-query-runner", () => ({
  useAtomQueryRunner:
    (family: string) => async (request: string | { input: { worktreePath: string } }) => {
      if (typeof request === "string") {
        return state.sessionLookupFails
          ? AsyncResult.failure(Cause.fail(new Error("Session lookup failed")))
          : AsyncResult.success({
              authenticated: true,
              scopes: [...(state.scopes.get(request) ?? [])],
              auth: { serverUpdateScope: "environment:maintain" },
            });
      }
      if (family === "taskFolder") {
        expect(state.scopes.get(secondary)).toContain(AuthFilesystemReadScope);
        return state.taskFolderFails
          ? AsyncResult.failure(Cause.fail(new Error("Task folder lookup failed")))
          : AsyncResult.success({ taskFolder: structuredClone(state.taskFolder) });
      }
      if (family === "worktreeThreadIds") {
        const deleted = state.requests.some((r) => r.action === "delete");
        const ids = state.occupants?.(request.input.worktreePath);
        return ids === null
          ? AsyncResult.failure(Cause.fail(new Error("Occupancy lookup failed")))
          : AsyncResult.success({ threadIds: ids ?? (deleted ? [] : state.worktreeThreadIds) });
      }
      if (family === "threadFamily") {
        return state.familyLookupFails
          ? AsyncResult.failure(Cause.fail(new Error("Family lookup failed")))
          : AsyncResult.success({ threads: state.familyThreads });
      }
      return state.archivedSnapshotFails
        ? AsyncResult.failure(Cause.fail(new Error("Archived snapshot lookup failed")))
        : AsyncResult.success({
            threads: state.freshArchive ?? state.archivedThreads,
            projects: [...state.projects, ...state.archivedProjects],
          });
    },
}));
vi.mock("../state/orchestration", () => ({
  orchestrationEnvironment: {
    archivedShellSnapshot: "archivedShellSnapshot",
    threadFamily: "threadFamily",
    worktreeThreadIds: "worktreeThreadIds",
  },
}));
vi.mock("../state/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../state/server")>();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    environmentServerConfigsAtom: Atom.make(new Map([["secondary", state.serverConfig]])),
  };
});
vi.mock("../state/threads", () => ({
  threadEnvironment: Object.fromEntries(
    [
      "archive",
      "unarchive",
      "delete",
      "settle",
      "unsettle",
      "pin",
      "unpin",
      "reorderPin",
      "snooze",
      "unsnooze",
      "stopSession",
    ].map((action) => [action, action]),
  ),
}));
vi.mock("../state/vcs", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    vcsEnvironment: {
      removeWorktree: {
        action: "removeWorktree",
        permissionAtom: (id: string) =>
          Atom.make(
            state.removalAllowed && state.scopes.get(id)?.has(AuthSourceControlWriteScope) === true,
          ),
      },
      refreshStatus: "refreshStatus",
    },
  };
});
vi.mock("../state/entities", () => ({
  readEnvironmentServerConfigLoaded: () => true,
  readThreadShell: (ref: ScopedThreadRef) =>
    state.threads.find(
      (thread) => thread.environmentId === ref.environmentId && thread.id === ref.threadId,
    ) ?? null,
  readThreadShells: () => state.threads,
  readEnvironmentThreadRefs: (environmentId: EnvironmentId) =>
    state.threads
      .filter((thread) => thread.environmentId === environmentId)
      .map((thread) => ({ environmentId, threadId: thread.id })),
  readProject: () => ({ workspaceRoot: "/project" }),
  readProjects: () => state.projects,
  readDelegatedUnderParent: () => new Set(),
}));
vi.mock("../components/Sidebar.logic", () => ({
  getFallbackThreadIdAfterDelete: () => null,
  pinOrderKeyBetween: () => "a",
}));
vi.mock("../composerDraftStore", () => ({
  useComposerDraftStore: (select: (store: unknown) => unknown) =>
    select({
      clearDraftThread: (ref: ScopedThreadRef) =>
        state.localEffects.push(`clear-draft:${ref.threadId}`),
      clearProjectDraftThreadById: () => state.localEffects.push("clear-project-draft"),
    }),
}));
vi.mock("../terminalUiStateStore", () => ({
  useTerminalUiStateStore: (select: (store: unknown) => unknown) =>
    select({
      clearTerminalUiState: () => state.localEffects.push("clear-terminal-ui"),
    }),
}));
vi.mock("../uiStateStore", () => ({
  useUiStateStore: (select: (store: unknown) => unknown) =>
    select({
      markThreadVisited: () => state.localEffects.push("mark-visited"),
    }),
}));
vi.mock("../lib/archivedThreadsState", () => ({
  refreshArchivedThreadsForEnvironment: () => state.localEffects.push("refresh-archive"),
  readArchivedThreadShell: (ref: ScopedThreadRef) =>
    state.archivedThreads.find(
      (thread) => thread.environmentId === ref.environmentId && thread.id === ref.threadId,
    ) ?? null,
  readArchivedThreadShells: (environmentId: EnvironmentId) =>
    state.archivedThreads.filter((thread) => thread.environmentId === environmentId),
  readArchivedProject: () => null,
  readArchivedProjects: (environmentId: EnvironmentId) =>
    state.archivedProjects.filter((project) => project.environmentId === environmentId),
}));
vi.mock("../lib/composerDraftUploads", () => ({
  releaseComposerDraftUploads: (ref: ScopedThreadRef) =>
    state.localEffects.push(`release-uploads:${ref.threadId}`),
}));
vi.mock("../localApi", () => ({
  readLocalApi: () => ({ dialogs: { confirm: state.confirm } }),
}));
vi.mock("../threadRoutes", () => ({
  resolveThreadRouteRef: () => null,
  buildThreadRouteParams: (ref: ScopedThreadRef) => ref,
}));
vi.mock("../components/ui/toast", () => ({
  stackedThreadToast: (toast: unknown) => toast,
  toastManager: {
    add: (toast: { title?: string }) => {
      if (toast.title) state.toasts.push(toast.title);
    },
  },
}));
vi.mock("./useHandleNewThread", () => ({ useNewThreadHandler: () => async () => {} }));
vi.mock("./useSettings", () => ({
  useClientSettings: (select: (settings: unknown) => unknown) =>
    select({
      sidebarThreadSortOrder: "createdAt",
      confirmThreadDelete: true,
      confirmThreadUnpin: true,
    }),
}));

import { useThreadActions } from "./useThreadActions";

function seedThreadPanelState(ref: ScopedThreadRef) {
  useRightPanelStore.getState().show(ref);
  useDiffPanelStore.getState().selectGitScope(ref, "branch");
  usePreviewMiniPlayerStore.getState().open(ref, browserMiniPlayerSource("tab"));
  setThreadDetailsExpanded(ref, "pullRequests", true);
}

function threadPanelStatePresence(ref: ScopedThreadRef) {
  const key = scopedThreadKey(ref);
  return {
    rightPanel: key in useRightPanelStore.getState().byThreadKey,
    diffPanel: key in useDiffPanelStore.getState().byThreadKey,
    miniPlayer: key in usePreviewMiniPlayerStore.getState().byThreadKey,
    threadDetailsExpanded: readThreadDetailsExpanded(ref, "pullRequests"),
  };
}
const panelStateKept = {
  rightPanel: true,
  diffPanel: true,
  miniPlayer: true,
  threadDetailsExpanded: true,
};
const panelStateCleared = {
  rightPanel: false,
  diffPanel: false,
  miniPlayer: false,
  threadDetailsExpanded: false,
};

const primary = EnvironmentId.make("primary");
const secondary = EnvironmentId.make("secondary");
const target = { environmentId: secondary, threadId: ThreadId.make("thread") };
type ThreadActions = ReturnType<typeof useThreadActions>;
const operations = [
  {
    name: "archive",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.archiveThread(ref),
  },
  {
    name: "unarchive",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.unarchiveThread(ref),
  },
  {
    name: "settle",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.settleThread(ref),
  },
  {
    name: "unsettle",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.unsettleThread(ref),
  },
  {
    name: "snooze",
    run: (actions: ThreadActions, ref: ScopedThreadRef) =>
      actions.snoozeThread(ref, "2099-01-01T00:00:00Z"),
  },
  {
    name: "unsnooze",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.unsnoozeThread(ref),
  },
  { name: "pin", run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.pinThread(ref) },
  {
    name: "unpin",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.unpinThread(ref),
  },
  {
    name: "reorderPin",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.reorderPinnedThread(ref, "b"),
  },
] as const;

function archivedShell(
  id: ThreadId,
  worktreePath: string,
  lineage?: {
    parentThreadId: ThreadId | null;
    relationshipToParent: "fork" | "subagent" | null;
    rootThreadId: ThreadId;
    sideChat?: boolean;
  },
) {
  return {
    environmentId: secondary,
    id,
    projectId: ProjectId.make("project"),
    title: "Archived worktree thread",
    worktreePath,
    lineage: lineage ?? { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    session: null,
    runtime: null,
    latestTurn: null,
  };
}

beforeEach(() => {
  state.serverConfig.shellThreadFamilies = false;
  state.serverConfig.environment.platform.os = "linux";
  state.removalAllowed = true;
  state.familyLookupFails = false;
  state.familyThreads = [];
  state.worktreeThreadIds = [];
  state.occupants = undefined;
  state.taskFolder = null;
  state.taskFolderFails = false;
  state.scopes = new Map([
    [primary, new Set([AuthOrchestrationOperateScope])],
    [secondary, new Set<string>()],
  ]);
  state.threads = [
    {
      environmentId: secondary,
      id: target.threadId,
      projectId: ProjectId.make("project"),
      title: "Thread",
      worktreePath: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: target.threadId },
      session: null,
      latestTurn: null,
    },
  ];
  state.archivedThreads = [];
  state.projects = [];
  state.archivedProjects = [];
  state.requests = [];
  state.localEffects = [];
  state.confirm.mockReset().mockResolvedValue(true);
  state.toasts = [];
  state.afterRequest = undefined;
  state.freshArchive = undefined;
  state.archivedSnapshotFails = false;
  state.sessionLookupFails = false;
  useRightPanelStore.setState(useRightPanelStore.getInitialState(), true);
  useDiffPanelStore.setState(useDiffPanelStore.getInitialState(), true);
  usePreviewMiniPlayerStore.setState(usePreviewMiniPlayerStore.getInitialState(), true);
  removeThreadDetailsExpanded(target);
  removeThreadDetailsExpanded(scopeThreadRef(secondary, ThreadId.make("side-chat")));
});

describe("thread action permissions", () => {
  it.each(operations)("$name requires the target environment's grant", async ({ run }) => {
    const result = await run(useThreadActions(), target);
    expect(result._tag).toBe("Failure");
    expect(state.requests).toEqual([]);
    expect(state.localEffects).toEqual([]);
  });

  it.each(operations)(
    "$name works after the target gains only task permission",
    async ({ name, run }) => {
      const actions = useThreadActions();
      state.scopes.get(primary)!.clear();
      state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
      expect((await run(actions, target))._tag).toBe("Success");
      expect(state.requests).toEqual([
        expect.objectContaining({ action: name, environmentId: secondary }),
      ]);
    },
  );

  it("names an archived thread in its delete confirmation and preserves it on cancel", async () => {
    state.threads = [];
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    state.confirm.mockResolvedValue(false);
    await useThreadActions().confirmAndDeleteThread(target, "Archived release notes");
    expect(state.confirm).toHaveBeenCalledWith(
      expect.stringContaining('Delete thread "Archived release notes"?'),
      { variant: "destructive" },
    );
    expect(state.requests).toEqual([]);
  });

  it("deletes an archived thread only with its own environment's grant", async () => {
    state.serverConfig.shellThreadFamilies = true;
    state.familyThreads = [
      {
        id: ThreadId.make("side-chat"),
        lineage: { parentThreadId: target.threadId, sideChat: true },
      },
      { id: ThreadId.make("fork"), lineage: { parentThreadId: target.threadId } },
      {
        id: ThreadId.make("other-side-chat"),
        lineage: { parentThreadId: ThreadId.make("other-parent"), sideChat: true },
      },
    ];
    state.threads = [];
    const sideChatRef = scopeThreadRef(secondary, ThreadId.make("side-chat"));
    seedThreadPanelState(target);
    setThreadDetailsExpanded(sideChatRef, "pullRequests", true);
    const actions = useThreadActions();
    await actions.deleteThread(target);
    expect(state.requests).toEqual([]);
    expect(threadPanelStatePresence(target)).toEqual(panelStateKept);
    expect(readThreadDetailsExpanded(sideChatRef, "pullRequests")).toBe(true);
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    expect((await actions.deleteThread(target))._tag).toBe("Success");
    expect(state.requests).toEqual([
      expect.objectContaining({ action: "delete", environmentId: secondary }),
    ]);
    expect(threadPanelStatePresence(target)).toEqual(panelStateCleared);
    expect(readThreadDetailsExpanded(sideChatRef, "pullRequests")).toBe(false);
    expect(state.localEffects).toEqual([
      "release-uploads:thread",
      "clear-draft:thread",
      "release-uploads:side-chat",
      "clear-draft:side-chat",
      "refresh-archive",
      "clear-terminal-ui",
    ]);
    expect(state.localEffects).not.toContain("clear-draft:fork");
    expect(state.localEffects).not.toContain("clear-draft:other-side-chat");

    // The family read only finds drafts to clear; it never blocks the delete.
    state.familyLookupFails = true;
    state.requests = [];
    state.localEffects = [];
    expect((await actions.deleteThread(target))._tag).toBe("Success");
    expect(state.requests).toEqual([
      expect.objectContaining({ action: "delete", environmentId: secondary }),
    ]);
    expect(state.localEffects).toContain("clear-draft:thread");
  });

  it.each([{ reason: "without source-control permission", sessionLookupFails: false }])(
    "deletes a worktree thread and keeps its worktree $reason",
    async ({ sessionLookupFails }) => {
      state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
      state.threads[0]!.worktreePath = "/worktrees/thread";
      state.sessionLookupFails = sessionLookupFails;
      seedThreadPanelState(target);
      expect((await useThreadActions().deleteThread(target))._tag).toBe("Success");
      expect(state.confirm).not.toHaveBeenCalled();
      expect(state.requests.map((request) => request.action)).toEqual(["stopSession", "delete"]);
      expect(state.localEffects).toContain("clear-terminal-ui");
      expect(threadPanelStatePresence(target)).toEqual(panelStateCleared);
    },
  );

  function seedWorktreeThread(
    children: ReadonlyArray<{
      id: ThreadId;
      parentId?: ThreadId;
      relationship: "fork" | "subagent";
      sideChat?: boolean;
    }> = [],
  ) {
    state.scopes
      .get(secondary)!
      .add(AuthOrchestrationOperateScope)
      .add(AuthSourceControlWriteScope);
    state.threads[0]!.worktreePath = "/worktrees/thread";
    for (const child of children) {
      state.threads.push({
        ...state.threads[0]!,
        id: child.id,
        lineage: {
          parentThreadId: child.parentId ?? target.threadId,
          relationshipToParent: child.relationship,
          rootThreadId: target.threadId,
          ...(child.sideChat ? { sideChat: true } : {}),
        },
      });
    }
  }

  async function expectWorktreeDelete(
    expected: "removed" | "kept",
    source: "live" | "archived" = "live",
  ) {
    state.confirm.mockClear();
    state.requests = [];
    expect((await useThreadActions().deleteThread(target))._tag).toBe("Success");
    expect(state.confirm).toHaveBeenCalledTimes(expected === "removed" ? 1 : 0);
    expect(state.requests.map((request) => request.action)).toEqual([
      ...(source === "live" ? ["stopSession"] : []),
      "delete",
      ...(expected === "removed" ? ["removeWorktree", "refreshStatus"] : []),
    ]);
  }

  it("offers to delete the worktree that only its side chats and subagents share", async () => {
    const sideChatId = ThreadId.make("side-chat");
    const subagentId = ThreadId.make("subagent");
    seedWorktreeThread([
      { id: sideChatId, relationship: "fork", sideChat: true },
      { id: subagentId, relationship: "subagent" },
      { id: ThreadId.make("nested-subagent"), parentId: subagentId, relationship: "subagent" },
      {
        id: ThreadId.make("nested-side-chat"),
        parentId: subagentId,
        relationship: "fork",
        sideChat: true,
      },
    ]);
    const sideChatRef = scopeThreadRef(secondary, sideChatId);
    setThreadDetailsExpanded(sideChatRef, "issues", true);
    await expectWorktreeDelete("removed");
    expect(readThreadDetailsExpanded(sideChatRef, "issues")).toBe(false);
  });

  it("offers to delete the worktree when idle subagents are omitted from the shell, and keeps it if family lookup fails", async () => {
    state.serverConfig.shellThreadFamilies = true;
    seedWorktreeThread();
    const subagentId = ThreadId.make("idle-subagent");
    const nestedId = ThreadId.make("idle-nested-subagent");
    state.worktreeThreadIds = [target.threadId, subagentId, nestedId];
    state.familyThreads = [
      {
        id: subagentId,
        lineage: { parentThreadId: target.threadId, relationshipToParent: "subagent" },
      },
      {
        id: nestedId,
        lineage: { parentThreadId: subagentId, relationshipToParent: "subagent" },
      },
    ];
    await expectWorktreeDelete("removed");

    state.familyLookupFails = true;
    await expectWorktreeDelete("kept");
  });

  it("keeps the worktree when a regular fork child shares it", async () => {
    seedWorktreeThread([{ id: ThreadId.make("fork"), relationship: "fork" }]);
    await expectWorktreeDelete("kept");
  });

  const folder: TaskFolder = {
    projectId: ProjectId.make("project"),
    projectRoot: "/project",
    anchor: "/",
    root: "/worktrees/task",
    projectPath: "/worktrees/task/ctx",
    projectIsWorktree: true,
    repositories: [{ name: "app", repositoryPath: "/app", worktreePath: "/worktrees/task/app" }],
  };

  function seedArchivedWorktree(worktreePath = folder.projectPath) {
    state.serverConfig.shellThreadFamilies = true;
    state.threads = [];
    state.scopes
      .get(secondary)!
      .add(AuthOrchestrationOperateScope)
      .add(AuthSourceControlWriteScope)
      .add(AuthFilesystemReadScope);
    state.projects = [
      { environmentId: secondary, id: folder.projectId, workspaceRoot: folder.projectRoot },
    ];
    state.worktreeThreadIds = [target.threadId];
    const archived = archivedShell(target.threadId, worktreePath);
    state.archivedThreads = [archived];
    return archived;
  }

  it("offers to delete an exclusive worktree when deleting an archived thread", async () => {
    seedArchivedWorktree();
    expect(
      (await useThreadActions().confirmAndDeleteThread(target, "Archived worktree thread"))._tag,
    ).toBe("Success");
    expect(state.confirm).toHaveBeenCalledTimes(2);
    expect(state.confirm).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("Delete the worktree too?"),
      { variant: "destructive" },
    );
    expect(state.requests.map((request) => request.action)).toEqual([
      "delete",
      "removeWorktree",
      "refreshStatus",
    ]);
  });

  it("checks all checkouts removed with a managed task folder", async () => {
    seedArchivedWorktree();
    state.taskFolder = folder;
    state.occupants = (path) =>
      path === folder.root ? [target.threadId, ThreadId.make("sibling")] : [target.threadId];
    await expectWorktreeDelete("kept", "archived");
    state.occupants = undefined;
    await expectWorktreeDelete("removed", "archived");
    expect(state.confirm.mock.calls[0]?.[0].split("\n")).toContain(folder.root);
    expect(state.requests[1]?.input).toMatchObject({
      cwd: folder.projectRoot,
      path: folder.projectPath,
    });
  });

  it.each([
    ["linux", "../task/ctx"],
    ["linux", "/worktrees/old/../task/ctx"],
    ["linux", "/worktrees//task/ctx"],
    ["linux", "C:\\worktrees\\task"],
    ["windows", "C:task"],
    ["windows", "C:\\worktrees/task"],
    ["windows", "C:\\worktrees\\..\\task"],
    ["windows", "\\\\host\\share\\task"],
    ["unknown", "/worktrees/task"],
  ])("keeps an ambiguous %s checkout at %s", async (os, path) => {
    seedArchivedWorktree(path);
    state.serverConfig.environment.platform.os = os;
    await expectWorktreeDelete("kept", "archived");
  });

  it("offers an exclusive Windows checkout on its own server", async () => {
    seedArchivedWorktree("C:\\worktrees\\task");
    state.serverConfig.environment.platform.os = "windows";
    await expectWorktreeDelete("removed", "archived");
  });

  it.each([
    { projectPath: "/registered/task/ctx" },
    { projectId: ProjectId.make("other") },
    { projectRoot: "/other" },
    { root: "/worktrees/elsewhere" },
    { repositories: [{ ...folder.repositories[0]!, worktreePath: "/worktrees/task/../app" }] },
  ])("keeps a managed folder whose mapping differs from the checkout %j", async (change) => {
    seedArchivedWorktree();
    state.taskFolder = { ...folder, ...change };
    await expectWorktreeDelete("kept", "archived");
  });

  it("keeps a task folder when a linked sibling has an occupant outside the root", async () => {
    seedArchivedWorktree();
    state.taskFolder = folder;
    state.occupants = (path) =>
      path === folder.repositories[0]!.worktreePath ? [ThreadId.make("alias")] : [target.threadId];
    await expectWorktreeDelete("kept", "archived");
  });

  it.each([
    { reason: "legacy server", legacy: true },
    { reason: "no directory access", denied: AuthFilesystemReadScope },
    { reason: "no source control access", denied: AuthSourceControlWriteScope },
    { reason: "task folder lookup failed", taskFolderFails: true },
    { reason: "archive lookup failed", archivedSnapshotFails: true },
    { reason: "occupancy lookup failed", occupancyFails: true },
    { reason: "remove command disabled", disabled: true },
    { reason: "target absent from occupancy", empty: true },
  ])("keeps the archived worktree with $reason", async (scenario) => {
    seedArchivedWorktree();
    if (scenario.legacy) state.serverConfig.shellThreadFamilies = false;
    if (scenario.denied) state.scopes.get(secondary)!.delete(scenario.denied);
    if (scenario.taskFolderFails) state.taskFolderFails = true;
    if (scenario.archivedSnapshotFails) state.archivedSnapshotFails = true;
    if (scenario.occupancyFails) state.occupants = () => null;
    if (scenario.disabled) state.removalAllowed = false;
    if (scenario.empty) state.worktreeThreadIds = [];
    await expectWorktreeDelete("kept", "archived");
  });

  it("does not offer a stale checkout even when the target still occupies the same folder", async () => {
    const archived = seedArchivedWorktree();
    state.taskFolder = folder;
    state.freshArchive = [{ ...archived, worktreePath: "/worktrees/task/app" }];
    await expectWorktreeDelete("kept", "archived");
  });

  async function expectKeptAfterConfirmation() {
    expect((await useThreadActions().deleteThread(target))._tag).toBe("Success");
    expect(state.confirm).toHaveBeenCalledOnce();
    expect(state.requests.map((request) => request.action)).toEqual(["delete"]);
  }

  it("rechecks the archived project after confirmation", async () => {
    const archived = seedArchivedWorktree();
    state.confirm.mockImplementation(async () => {
      state.freshArchive = [{ ...archived, projectId: ProjectId.make("elsewhere") }];
      return true;
    });
    await expectKeptAfterConfirmation();
  });

  it("keeps the worktree if another thread joined during confirmation", async () => {
    seedArchivedWorktree();
    state.confirm.mockImplementation(async () => {
      state.worktreeThreadIds.push(ThreadId.make("joined"));
      return true;
    });
    await expectKeptAfterConfirmation();
  });

  it("keeps the worktree if the task folder changes after deleting the thread", async () => {
    seedArchivedWorktree();
    state.afterRequest = () => {
      state.taskFolder = folder;
    };
    await expectKeptAfterConfirmation();
  });

  it("keeps a checkout claimed by a project after deletion", async () => {
    seedArchivedWorktree();
    state.taskFolder = folder;
    state.afterRequest = () => {
      state.projects.push({
        environmentId: secondary,
        id: ProjectId.make("new"),
        workspaceRoot: "/worktrees/task/app",
      });
    };
    await expectKeptAfterConfirmation();
  });

  it("requires zero occupants after deletion, even for a cascading child", async () => {
    seedArchivedWorktree();
    const child = ThreadId.make("child");
    state.familyThreads = [
      {
        id: child,
        lineage: {
          parentThreadId: target.threadId,
          relationshipToParent: "subagent",
          rootThreadId: target.threadId,
        },
      },
    ];
    state.worktreeThreadIds.push(child);
    state.afterRequest = () => {
      state.occupants = () => [child];
    };
    await expectKeptAfterConfirmation();
  });

  it("keeps the checkout when another thread joins after deletion", async () => {
    seedArchivedWorktree();
    state.afterRequest = () => {
      state.occupants = () => [ThreadId.make("unarchived-occupant")];
    };
    await expectKeptAfterConfirmation();
  });

  it("keeps an archived thread's worktree when another thread or project uses it", async () => {
    const archivedTarget = seedArchivedWorktree();

    // Another archived thread inside the worktree keeps it.
    state.archivedThreads = [
      archivedTarget,
      archivedShell(ThreadId.make("other-archived"), folder.projectPath + "/nested"),
    ];
    await expectWorktreeDelete("kept", "archived");

    // A project rooted inside the worktree keeps it.
    state.archivedThreads = [archivedTarget];
    const nestedProject = {
      environmentId: secondary,
      id: ProjectId.make("nested-project"),
      workspaceRoot: folder.projectPath + "/subproject",
    };
    state.projects.push(nestedProject);
    await expectWorktreeDelete("kept", "archived");

    state.projects.pop();
    const archivedSideChatId = ThreadId.make("archived-side-chat");
    state.archivedThreads = [
      archivedTarget,
      archivedShell(archivedSideChatId, folder.projectPath, {
        parentThreadId: target.threadId,
        relationshipToParent: "fork",
        rootThreadId: target.threadId,
        sideChat: true,
      }),
    ];
    state.worktreeThreadIds = [target.threadId, archivedSideChatId];
    await expectWorktreeDelete("removed", "archived");

    state.worktreeThreadIds = [target.threadId, ThreadId.make("other-occupant")];
    await expectWorktreeDelete("kept", "archived");

    state.worktreeThreadIds = [target.threadId, archivedSideChatId];
    state.freshArchive = [archivedTarget];
    await expectWorktreeDelete("kept", "archived");

    state.freshArchive = undefined;
    state.archivedProjects = [nestedProject];
    await expectWorktreeDelete("kept", "archived");
  });
});
