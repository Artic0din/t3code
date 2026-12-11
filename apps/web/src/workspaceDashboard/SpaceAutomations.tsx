/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import type { ScopedProjectRef } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";

export function SpaceAutomations({
  project,
  machine,
}: {
  readonly project: ScopedProjectRef;
  /** Names the machine when the Space is on several. */
  readonly machine?: string | undefined;
}) {
  const query = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({
      environmentId: project.environmentId,
      input: {},
    }),
  );
  const tasks = query.data?.tasks.filter((task) => task.projectId === project.projectId);
  return (
    <section>
      <h2>{machine ?? "Automations"}</h2>
      {query.error ? (
        <p>{query.error}</p>
      ) : tasks === undefined ? (
        <p>Loading…</p>
      ) : tasks.length === 0 ? (
        <p>No scheduled tasks</p>
      ) : (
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
      )}
    </section>
  );
}
