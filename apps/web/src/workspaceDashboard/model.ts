import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { projectKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { movedThreadCopyKeys } from "@t3tools/client-runtime/state/thread-list";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { sortPinnedThreadsByOrderKey } from "@t3tools/client-runtime/state/thread-sort";
import type {
  RuntimeRequestId,
  ScopedProjectRef,
  ScopedThreadRef,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import * as DateTime from "effect/DateTime";

export interface WorkspaceThread {
  readonly ref: ScopedThreadRef;
  readonly thread: EnvironmentThreadShell;
  readonly project: EnvironmentProject;
}

type RequestNominee = WorkspaceThread & {
  readonly kind: "approval" | "question";
  readonly requestId: RuntimeRequestId;
  readonly since: string;
  readonly parentTitle: string | null;
};

export interface Space {
  readonly ref: ScopedProjectRef;
  readonly project: EnvironmentProject;
  readonly lead: WorkspaceThread | null;
  readonly leadChildren: readonly WorkspaceThread[];
  readonly otherChats: readonly WorkspaceThread[];
  readonly waiting: readonly RequestNominee[];
  readonly workingCount: number;
  readonly openPullRequests: readonly {
    readonly project: WorkspaceThread["project"];
    readonly link: ThreadPullRequestLink;
  }[];
  readonly updatedAt: string;
  readonly quiet: boolean;
}

interface Workspace {
  readonly spaces: readonly Space[];
  readonly running: readonly WorkspaceThread[];
  readonly waiting: readonly RequestNominee[];
  readonly hiddenCount: number;
}

function projectRef(project: EnvironmentProject) {
  return scopeProjectRef(project.environmentId, project.id);
}

function parentRef(thread: EnvironmentThreadShell): ScopedThreadRef | null {
  const delegated = thread.delegatedFrom;
  if (delegated) return scopeThreadRef(delegated.environmentId, delegated.threadId);
  const parentId =
    thread.forkedFrom?.type === "run" ? thread.forkedFrom.threadId : thread.lineage.parentThreadId;
  return parentId === null ? null : scopeThreadRef(thread.environmentId, parentId);
}

function newestFirst(left: WorkspaceThread, right: WorkspaceThread) {
  return (
    right.thread.updatedAt.localeCompare(left.thread.updatedAt) ||
    threadKey(left.ref).localeCompare(threadKey(right.ref))
  );
}

function nominee(
  row: WorkspaceThread,
  parent: WorkspaceThread | undefined,
  clock: { readonly now: string },
): RequestNominee | null {
  const { thread } = row;
  const request = thread.source.pendingRuntimeRequest;
  if (
    request === null ||
    request.kind === "auth_refresh" ||
    request.kind === "dynamic_tool_call" ||
    request.userOnly ||
    effectiveSnoozed(thread, clock)
  ) {
    return null;
  }

  return {
    ...row,
    kind: request.kind === "user_input" ? "question" : "approval",
    requestId: request.id,
    since: DateTime.formatIso(request.createdAt),
    parentTitle: parent?.thread.title ?? thread.delegatedFrom?.title ?? null,
  };
}

/** A thread can ask again, so each request is identified with its thread. */
export function requestKey(request: Pick<RequestNominee, "ref" | "requestId">) {
  return JSON.stringify([threadKey(request.ref), request.requestId]);
}

export function isWorkspaceProject(project: EnvironmentProject) {
  return project.archivedAt == null && !project.isScratch;
}

export function deriveWorkspace(
  projects: readonly EnvironmentProject[],
  visibleShells: readonly EnvironmentThreadShell[],
  now: number,
  isHidden: (key: string) => boolean = () => false,
): Workspace {
  const clock = { now: DateTime.formatIso(DateTime.makeUnsafe(now)) };
  const projectsByKey = new Map(
    projects
      .filter(isWorkspaceProject)
      .map((project) => [projectKey(projectRef(project)), project]),
  );
  const candidates: WorkspaceThread[] = [];
  for (const thread of visibleShells) {
    if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
    const project = projectsByKey.get(
      projectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
    );
    if (project)
      candidates.push({ ref: scopeThreadRef(thread.environmentId, thread.id), thread, project });
  }
  const departed = movedThreadCopyKeys(candidates.map((row) => row.thread));
  const rows = candidates.filter((row) => !departed.has(threadKey(row.ref))).sort(newestFirst);

  const rowsByKey = new Map(rows.map((row) => [threadKey(row.ref), row]));
  const parentsByKey = new Map(
    rows.map((row) => {
      const parent = parentRef(row.thread);
      return [threadKey(row.ref), parent === null ? undefined : rowsByKey.get(threadKey(parent))];
    }),
  );
  const leadsByProject = new Map<string, WorkspaceThread>();
  const leadOwners = new Map<string, string>();
  const pinned = sortPinnedThreadsByOrderKey(
    rows.filter((row) => row.thread.pinnedAt !== null).map((row) => row.thread),
  );
  for (const thread of pinned) {
    const key = projectKey(scopeProjectRef(thread.environmentId, thread.projectId));
    const refKey = threadKey(scopeThreadRef(thread.environmentId, thread.id));
    const row = rowsByKey.get(refKey);
    if (!row || leadsByProject.has(key)) continue;
    leadsByProject.set(key, row);
    leadOwners.set(refKey, key);
  }

  const resolvedLeadOwners = new Map<string, string | null>(leadOwners);
  function leadOwner(row: WorkspaceThread) {
    const visited = new Set<string>();
    let ancestor: WorkspaceThread | undefined = row;
    let owner = null;
    while (ancestor) {
      const key = threadKey(ancestor.ref);
      if (resolvedLeadOwners.has(key)) {
        owner = resolvedLeadOwners.get(key) ?? null;
        break;
      }
      if (visited.has(key)) break;
      visited.add(key);
      ancestor = parentsByKey.get(key);
    }
    for (const key of visited) resolvedLeadOwners.set(key, owner);
    return owner;
  }

  const rowsBySpace = new Map<string, WorkspaceThread[]>();
  const working = new Set<WorkspaceThread>();
  let hiddenCount = 0;
  const waiting = rows.flatMap((row) => {
    const owner = leadOwner(row) ?? projectKey(projectRef(row.project));
    const spaceRows = rowsBySpace.get(owner);
    if (spaceRows) spaceRows.push(row);
    else rowsBySpace.set(owner, [row]);

    if (isThreadWorking(row.thread)) working.add(row);
    const request = nominee(row, parentsByKey.get(threadKey(row.ref)), clock);
    if (request === null) return [];
    if (isHidden(requestKey(request))) {
      hiddenCount += 1;
      return [];
    }
    return [request];
  });
  waiting.sort(
    (left, right) =>
      left.kind.localeCompare(right.kind) ||
      left.since.localeCompare(right.since) ||
      threadKey(left.ref).localeCompare(threadKey(right.ref)),
  );
  const waitingBySpace = new Map<string, RequestNominee[]>();
  for (const request of waiting) {
    const owner = leadOwner(request) ?? projectKey(projectRef(request.project));
    const requests = waitingBySpace.get(owner);
    if (requests) requests.push(request);
    else waitingBySpace.set(owner, [request]);
  }

  const spaces = [...projectsByKey.entries()].map(([key, project]): Space => {
    const threads = rowsBySpace.get(key) ?? [];
    const requests = waitingBySpace.get(key) ?? [];
    const lead = leadsByProject.get(key) ?? null;
    const leadChildren: WorkspaceThread[] = [];
    const otherChats: WorkspaceThread[] = [];
    const openPullRequests = new Map<string, Space["openPullRequests"][number]>();
    let active = false;
    let workingCount = 0;
    for (const row of threads) {
      const { thread } = row;
      const isWorking = working.has(row);
      if (isWorking) workingCount += 1;
      const isActive =
        isWorking ||
        (thread.settledAt === null &&
          thread.settledOverride !== "settled" &&
          !effectiveSnoozed(thread, clock));
      if (isActive) active = true;
      if (row !== lead) {
        if (leadOwner(row) === key) leadChildren.push(row);
        else if (isActive) otherChats.push(row);
      }
      for (const link of visibleThreadPullRequests(thread.pullRequests)) {
        if (link.snapshot?.state === "open" && !openPullRequests.has(link.url)) {
          openPullRequests.set(link.url, { link, project: row.project });
        }
      }
    }

    return {
      ref: projectRef(project),
      project,
      lead,
      leadChildren,
      otherChats,
      waiting: requests,
      workingCount,
      openPullRequests: [...openPullRequests.values()],
      updatedAt:
        threads[0] && threads[0].thread.updatedAt > project.updatedAt
          ? threads[0].thread.updatedAt
          : project.updatedAt,
      quiet: !active && requests.length === 0,
    };
  });
  spaces.sort(
    (left, right) =>
      Number(right.waiting.length > 0) - Number(left.waiting.length > 0) ||
      right.workingCount - left.workingCount ||
      right.updatedAt.localeCompare(left.updatedAt) ||
      projectKey(left.ref).localeCompare(projectKey(right.ref)),
  );

  return { spaces, running: [...working], waiting, hiddenCount };
}
