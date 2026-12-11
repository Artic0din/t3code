import { getRouteApi, Outlet, useMatches } from "@tanstack/react-router";

import { GlobalVoiceInputIndicator } from "../components/chat/GlobalVoiceInputIndicator";
import { HostedEmptyState } from "../components/HostedEmptyState";
import { useEnvironments } from "../state/environments";
import { WorkspaceHome } from "./WorkspaceHome";

const rootRoute = getRouteApi("__root__");

export function WorkspaceOutlet() {
  const isHome = useMatches({ select: (matches) => matches.at(-1)?.routeId === "/_chat/" });
  const { authGateState } = rootRoute.useRouteContext();
  return isHome ? (
    <>
      <WorkspaceHomeRoute hosted={authGateState.status === "hosted-static"} />
      <GlobalVoiceInputIndicator hidden={false} />
    </>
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
