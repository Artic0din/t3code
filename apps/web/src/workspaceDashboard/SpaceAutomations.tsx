/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { useAtomValue } from "@effect/atom-react";
import type { ScopedProjectRef } from "@t3tools/contracts";
import { parseProjectKey, projectKey } from "@t3tools/client-runtime/state/entities";
import { Link } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";

import { serverEnvironment } from "../state/server";

const projectTasksAtom = Atom.family((key: string) =>
  Atom.make((get) =>
    (JSON.parse(key) as readonly string[]).map((key) => {
      const project = parseProjectKey(key);
      const result = get(
        serverEnvironment.scheduledTasksLive({
          environmentId: project.environmentId,
          input: {},
        }),
      );
      const data = AsyncResult.getOrElse(result, () => null);
      return {
        key,
        project,
        tasks: data?.tasks.filter((task) => task.projectId === project.projectId) ?? [],
        loading: data === null && result._tag !== "Failure",
        unavailable: data === null && result._tag === "Failure",
      };
    }),
  ),
);

export function useSpaceAutomations(projects: readonly ScopedProjectRef[]) {
  return useAtomValue(projectTasksAtom(JSON.stringify(projects.map(projectKey))));
}

export function SpaceAutomations({
  groups,
  machineLabel,
}: {
  readonly groups: ReturnType<typeof useSpaceAutomations>;
  readonly machineLabel: (id: ScopedProjectRef["environmentId"]) => string | undefined;
}) {
  return groups.map(({ key, project, tasks, loading, unavailable }) => (
    <section key={key}>
      <h2>
        {groups.length > 1 ? (machineLabel(project.environmentId) ?? "Automations") : "Automations"}
      </h2>
      {tasks.length > 0 ? (
        <ul>
          {tasks.map((task) => (
            <li key={task.id}>
              <Link
                to="/settings/scheduled-tasks"
                search={{ environmentId: project.environmentId, taskId: task.id }}
              >
                {task.title}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p>{loading ? "Loading…" : unavailable ? "Not connected" : "No scheduled tasks"}</p>
      )}
    </section>
  ));
}
