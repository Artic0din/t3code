/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import type { Space } from "./model";
import { useSpaceMenu } from "./useSpaceMenu";
import { projectKey } from "@t3tools/client-runtime/state/entities";
import { Link } from "@tanstack/react-router";

import { useEnvironment } from "../state/environments";
import { useWorkspace } from "./useWorkspace";
import { SpaceMark, MachineMark } from "./WorkspaceRows";

import { DashboardPage } from "./WorkspaceSpaceLayout";

export function WorkspaceSpaces() {
  const { workspace } = useWorkspace();
  return (
    <DashboardPage title="Spaces">
      <div data-spaces="">
        <h1>Spaces</h1>
        <ul data-space-rows="">
          {workspace.spaces.map((space) => (
            <SpaceRow key={projectKey(space.ref)} space={space} />
          ))}
        </ul>
      </div>
    </DashboardPage>
  );
}

function SpaceRow({ space }: { readonly space: Space }) {
  const machine = useEnvironment(space.latestMachine);
  const { menuProps } = useSpaceMenu(space);
  const open = space.openPullRequests.length;
  return (
    <li {...menuProps}>
      <Link to="/spaces/$environmentId/$projectId" params={space.ref}>
        <span data-home-project-mark="">
          <SpaceMark project={space.project} />
        </span>
        <span>
          <strong>{space.project.title}</strong>
          {space.lead ? <small>{`Lead: ${space.lead.thread.title}`}</small> : null}
        </span>
        <small>
          {space.waiting.length > 0 ? (
            <span data-space-waiting="">{`${space.waiting.length} waiting`}</span>
          ) : null}
          {space.workingCount > 0 ? <span>{`${space.workingCount} working`}</span> : null}
          {open > 0 ? (
            <span>
              {open} {open === 1 ? "open PR" : "open PRs"}
            </span>
          ) : null}
          <MachineMark machine={machine} />
        </small>
      </Link>
    </li>
  );
}
