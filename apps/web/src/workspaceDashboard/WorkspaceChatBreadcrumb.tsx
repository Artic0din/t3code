/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { Link } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";

import { ProjectFavicon } from "../components/ProjectFavicon";
import { MiddleTruncate } from "../components/ui/middle-truncate";
import {
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "../components/WorkspaceBreadcrumb";

import { spaceHolds } from "./model";
import { useWorkspace } from "./useWorkspace";

export function WorkspaceChatBreadcrumb({
  project,
  threadRef,
  title,
}: {
  readonly project: EnvironmentProject;
  readonly threadRef: ScopedThreadRef;
  readonly title: string;
}) {
  const { workspace } = useWorkspace();
  const matchesThread = ({ ref }: { readonly ref: ScopedThreadRef }) =>
    ref.environmentId === threadRef.environmentId && ref.threadId === threadRef.threadId;
  const space =
    workspace.spaces.find(
      ({ lead, leadChildren }) => (lead && matchesThread(lead)) || leadChildren.some(matchesThread),
    ) ??
    workspace.spaces.find((space) =>
      spaceHolds(space, { environmentId: project.environmentId, projectId: project.id }),
    );
  const spaceProject = space?.project ?? project;
  return (
    <>
      <WorkspaceBreadcrumbItem>
        <Link to="/spaces" data-workspace-chat-crumb="">
          Spaces
        </Link>
      </WorkspaceBreadcrumbItem>
      <WorkspaceBreadcrumbSeparator>·</WorkspaceBreadcrumbSeparator>
      <WorkspaceBreadcrumbItem className="shrink">
        <Link
          to="/spaces/$environmentId/$projectId"
          params={{ environmentId: spaceProject.environmentId, projectId: spaceProject.id }}
          data-workspace-chat-crumb=""
        >
          <ProjectFavicon project={spaceProject} className="size-3.5 shrink-0" />
          <MiddleTruncate
            data-slot="workspace-breadcrumb-text"
            value={space?.project.title ?? title}
            showTitle={false}
            variant="cap-aligned"
          />
        </Link>
      </WorkspaceBreadcrumbItem>
      <WorkspaceBreadcrumbSeparator>·</WorkspaceBreadcrumbSeparator>
    </>
  );
}
