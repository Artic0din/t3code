import { presentThreadShell, scopeProject } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2PendingRuntimeRequestSummary,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { makeThreadFixture } from "../test-fixtures";

export const local = EnvironmentId.make("local");
export const remote = EnvironmentId.make("remote");
export const fixtureTime = "2026-01-01T00:00:00.000Z";

export function project(id: string, environmentId = local, title = id) {
  return scopeProject(environmentId, {
    id: ProjectId.make(id),
    title,
    workspaceRoot: "/workspace/" + id,
    defaultModelSelection: null,
    scripts: [],
    createdAt: fixtureTime,
    updatedAt: fixtureTime,
  });
}

export function shell(
  title: string,
  owner: ReturnType<typeof project>,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
) {
  const id = overrides.id ?? ThreadId.make(title);
  const base = makeThreadFixture({ id, title, projectId: owner.id }).source;
  return presentThreadShell(owner.environmentId, { ...base, ...overrides });
}

export function backgroundWait(owner: ReturnType<typeof project>) {
  return shell("Background wait", owner, {
    status: "completed",
    pendingBackgroundTasks: [
      { taskId: "wait", kind: "command", awaited: true, needsUserAction: true },
    ],
  });
}

export function summary(
  id: string,
  kind: OrchestrationV2PendingRuntimeRequestSummary["kind"],
  options: Partial<OrchestrationV2PendingRuntimeRequestSummary> = {},
): OrchestrationV2PendingRuntimeRequestSummary {
  return {
    id: RuntimeRequestId.make(id),
    kind,
    createdAt: DateTime.makeUnsafe(fixtureTime),
    ...options,
  };
}
