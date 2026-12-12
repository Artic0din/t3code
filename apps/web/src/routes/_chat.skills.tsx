import { createFileRoute } from "@tanstack/react-router";

import { WorkspaceSkills } from "../workspaceDashboard/WorkspaceSkills";

export const Route = createFileRoute("/_chat/skills")({ component: WorkspaceSkills });
