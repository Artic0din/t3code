import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { createFileRoute, notFound } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { WorkspaceSpace } from "../workspaceDashboard/WorkspaceDashboard";

const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);
const decodeProjectId = Schema.decodeUnknownOption(ProjectId);

function SpaceRouteView() {
  const { environmentId, projectId } = Route.useParams();
  const environment = decodeEnvironmentId(environmentId);
  const project = decodeProjectId(projectId);
  if (Option.isNone(environment) || Option.isNone(project)) throw notFound();

  return <WorkspaceSpace projectRef={scopeProjectRef(environment.value, project.value)} />;
}

export const Route = createFileRoute("/_chat/spaces/$environmentId/$projectId")({
  component: SpaceRouteView,
});
