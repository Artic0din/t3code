import { createFileRoute } from "@tanstack/react-router";

import { WorkspaceSpaces } from "../workspaceDashboard/WorkspaceDashboard";

export const Route = createFileRoute("/_chat/spaces/")({ component: WorkspaceSpaces });
