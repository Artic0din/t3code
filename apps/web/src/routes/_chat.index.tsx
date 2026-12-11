import { createFileRoute } from "@tanstack/react-router";

import { HostedEmptyState } from "../components/HostedEmptyState";
import { useEnvironments } from "../state/environments";
import { WorkspaceHome } from "../workspaceDashboard/WorkspaceDashboard";

function ChatIndexRouteView() {
  const { authGateState } = Route.useRouteContext();
  const { environments, isReady } = useEnvironments();

  if (authGateState.status === "hosted-static") {
    if (!isReady) return null;
    if (environments.length === 0) return <HostedEmptyState />;
  }

  return <WorkspaceHome />;
}

export const Route = createFileRoute("/_chat/")({ component: ChatIndexRouteView });
