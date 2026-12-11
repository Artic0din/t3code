import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { projectKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  buildProjectGroups,
  type ProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { movedThreadCopyKeys } from "@t3tools/client-runtime/state/threads";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { sortPinnedThreadsByOrderKey } from "@t3tools/client-runtime/state/thread-sort";
import {
  RuntimeRequestId,
  type EnvironmentId,
  type ScopedProjectRef,
  type ScopedThreadRef,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import * as DateTime from "effect/DateTime";

export interface WorkspaceThread {
  readonly ref: ScopedThreadRef;
  readonly thread: EnvironmentThreadShell;
  /** Its Space's project, which can be another machine's copy of the thread's own. */
  readonly project: EnvironmentProject;
}

type RequestNominee = WorkspaceThread & {
  readonly kind: "approval" | "question";
  readonly requestId: RuntimeRequestId;
  /** Sign-in cards, and waits on something only the user can do, are answered in their chat. */
  readonly chatOnly: boolean;
  readonly since: string;
  readonly parentTitle: string | null;
};

export interface Space {
  /** T3's key for the project group, which names its settings page. */
  readonly key: string;
  readonly ref: ScopedProjectRef;
  readonly project: EnvironmentProject;
  /** Every machine's copy of the project, `project` included. */
  readonly copies: readonly EnvironmentProject[];
  readonly pinned: boolean;
  readonly lead: WorkspaceThread | null;
  readonly threads: readonly WorkspaceThread[];
  readonly leadChildren: readonly WorkspaceThread[];
  readonly otherChats: readonly WorkspaceThread[];
  readonly waiting: readonly RequestNominee[];
  readonly workingCount: number;
  readonly openPullRequests: readonly {
    readonly projectRef: ScopedProjectRef;
    readonly link: ThreadPullRequestLink;
  }[];
  readonly updatedAt: string;
  /** The machine with the latest activity. */
  readonly latestMachine: EnvironmentId;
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
  if (
    (!thread.hasPendingApprovals && !thread.hasPendingUserInput) ||
    effectiveSnoozed(thread, clock)
  ) {
    return null;
  }
  const pending = thread.source.pendingRuntimeRequest;
  const request = pending?.kind === "auth_refresh" ? null : pending;

  return {
    ...row,
    kind: thread.hasPendingApprovals ? "approval" : "question",
    requestId: request?.id ?? RuntimeRequestId.make("wait:" + thread.pendingUserInputAt),
    chatOnly: !request || request.userOnly === true || request.kind === "dynamic_tool_call",
    since: request
      ? DateTime.formatIso(request.createdAt)
      : (thread.pendingUserInputAt ?? thread.updatedAt),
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

/** Whether the project is this Space's, on any machine. */
export function spaceHolds(
  space: Space,
  ref: { readonly environmentId: string; readonly projectId: string },
) {
  return space.copies.some(
    (copy) => copy.environmentId === ref.environmentId && copy.id === ref.projectId,
  );
}

export function deriveWorkspace(
  projects: readonly EnvironmentProject[],
  visibleShells: readonly EnvironmentThreadShell[],
  now: number,
  isHidden: (key: string) => boolean = () => false,
  grouping: ProjectGroupingSettings = {
    sidebarProjectGroupingMode: "repository",
    sidebarProjectGroupingOverrides: {},
  },
  preferredEnvironmentId: EnvironmentId | null = null,
  previousLeads: ReadonlySet<string> = new Set(),
): Workspace {
  const clock = { now: DateTime.formatIso(DateTime.makeUnsafe(now)) };
  // Scratch chats have no Space, but their requests still need the user.
  const projectsByKey = new Map(
    projects
      .filter((project) => project.archivedAt == null)
      .map((project) => [projectKey(projectRef(project)), project]),
  );
  const groups = buildProjectGroups({
    projects: projects.filter(isWorkspaceProject),
    settings: grouping,
    preferredEnvironmentId,
  }).map((group) => ({
    ...group,
    copies: group.memberProjectRefs.flatMap(
      (member) => projectsByKey.get(projectKey(member)) ?? [],
    ),
  }));
  for (const { memberProjectRefs, representative } of groups) {
    for (const member of memberProjectRefs) projectsByKey.set(projectKey(member), representative);
  }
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
    const refKey = threadKey(scopeThreadRef(thread.environmentId, thread.id));
    const row = rowsByKey.get(refKey);
    if (!row || row.project.isScratch) continue;
    const key = projectKey(projectRef(row.project));
    if (leadsByProject.has(key)) continue;
    leadsByProject.set(key, row);
    leadOwners.set(refKey, key);
  }

  const inactive = (row: WorkspaceThread) =>
    row.thread.settledAt !== null ||
    row.thread.settledOverride === "settled" ||
    effectiveSnoozed(row.thread, clock);
  const named = rows.filter(
    (row) =>
      !row.project.isScratch &&
      row.thread.title.trim().toLowerCase() === `${row.project.title.trim().toLowerCase()} lead`,
  );
  for (const row of named) {
    if (inactive(row)) continue;
    const key = projectKey(projectRef(row.project));
    const lead = leadsByProject.get(key);
    if (
      lead?.thread.pinnedAt != null ||
      (lead &&
        (lead.thread.createdAt > row.thread.createdAt ||
          (lead.thread.createdAt === row.thread.createdAt &&
            threadKey(lead.ref) < threadKey(row.ref))))
    )
      continue;
    leadsByProject.set(key, row);
  }
  for (const [key, lead] of leadsByProject) leadOwners.set(threadKey(lead.ref), key);

  const parents = new Set(parentsByKey.values());
  const formerLeads = new Set<WorkspaceThread>();
  const namedCandidates = new Set(named);
  for (const row of rows) {
    const key = projectKey(projectRef(row.project));
    const lead = leadsByProject.get(key);
    if (row === lead) continue;
    const knownLead = previousLeads.has(threadKey(row.ref));
    const historicalLead =
      namedCandidates.has(row) &&
      parents.has(row) &&
      parentRef(row.thread) === null &&
      (inactive(row) || (lead && row.thread.createdAt < lead.thread.createdAt));
    if (knownLead || historicalLead) {
      formerLeads.add(row);
      leadOwners.set(threadKey(row.ref), key);
    }
  }

  const leadRoots = new Set([...leadsByProject.values(), ...formerLeads]);
  const rootsByThread = new Map<WorkspaceThread, WorkspaceThread | null>();
  function leadRoot(row: WorkspaceThread) {
    const visited = new Set<WorkspaceThread>();
    let ancestor: WorkspaceThread | undefined = row;
    let root = null;
    while (ancestor && !visited.has(ancestor)) {
      if (leadRoots.has(ancestor)) {
        root = ancestor;
        break;
      }
      if (rootsByThread.has(ancestor)) {
        root = rootsByThread.get(ancestor) ?? null;
        break;
      }
      visited.add(ancestor);
      ancestor = parentsByKey.get(threadKey(ancestor.ref));
    }
    for (const entry of visited) rootsByThread.set(entry, root);
    return root;
  }

  function leadOwner(row: WorkspaceThread) {
    const root = leadRoot(row);
    return root ? leadOwners.get(threadKey(root.ref)) : undefined;
  }

  const rowsBySpace = new Map<string, WorkspaceThread[]>();
  const working = new Set<WorkspaceThread>();
  let hiddenCount = 0;
  const waiting = rows.flatMap((row) => {
    const owner = leadOwner(row) ?? projectKey(projectRef(row.project));
    const spaceRows = rowsBySpace.get(owner);
    if (spaceRows) spaceRows.push(row);
    else rowsBySpace.set(owner, [row]);

    if (!row.project.isScratch && isThreadWorking(row.thread)) working.add(row);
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

  const spaces = groups.map(({ key: groupKey, representative: project, copies, pinned }): Space => {
    const key = projectKey(projectRef(project));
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
      const isActive = isWorking || !inactive(row);
      if (isActive) active = true;
      if (row !== lead) {
        if (formerLeads.has(row)) {
          if (isWorking || thread.hasPendingApprovals || thread.hasPendingUserInput)
            otherChats.push(row);
        } else if (leadOwner(row) === key) {
          const root = leadRoot(row);
          if (isActive || (root && formerLeads.has(root))) leadChildren.push(row);
        } else if (isActive) {
          otherChats.push(row);
        }
      }
      for (const link of visibleThreadPullRequests(thread.pullRequests)) {
        if (link.snapshot?.state === "open" && !openPullRequests.has(link.url)) {
          openPullRequests.set(link.url, {
            link,
            projectRef: scopeProjectRef(thread.environmentId, thread.projectId),
          });
        }
      }
    }

    const latestCopy = copies.reduce((latest, copy) =>
      copy.updatedAt > latest.updatedAt ? copy : latest,
    );
    const latest =
      threads[0] && threads[0].thread.updatedAt > latestCopy.updatedAt
        ? threads[0].thread
        : latestCopy;

    return {
      key: groupKey,
      ref: projectRef(project),
      project,
      copies,
      pinned,
      lead,
      threads,
      leadChildren,
      otherChats,
      waiting: requests,
      workingCount,
      openPullRequests: [...openPullRequests.values()],
      updatedAt: latest.updatedAt,
      latestMachine: latest.environmentId,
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
