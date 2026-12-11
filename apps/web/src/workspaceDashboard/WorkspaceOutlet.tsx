import { getRouteApi, Outlet, useChildMatches } from "@tanstack/react-router";

import { HostedEmptyState } from "../components/HostedEmptyState";
import { useEnvironments } from "../state/environments";
import { WorkspaceHome } from "./WorkspaceDashboard";

const chatRoute = getRouteApi("/_chat");

export function WorkspaceOutlet() {
  const isHome = useChildMatches({ select: (matches) => matches[0]?.routeId === "/_chat/" });
  const { authGateState } = chatRoute.useRouteContext();
  return isHome ? (
    <WorkspaceHomeRoute hosted={authGateState.status === "hosted-static"} />
  ) : (
    <Outlet />
  );
}

export function WorkspaceHomeRoute({ hosted }: { readonly hosted: boolean }) {
  const { environments, isReady } = useEnvironments();
  if (hosted) {
    if (!isReady) return null;
    if (environments.length === 0) return <HostedEmptyState />;
  }
  return <WorkspaceHome />;
}
