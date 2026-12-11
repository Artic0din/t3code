import { getRouteApi, Outlet, useMatches } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { GlobalVoiceInputIndicator } from "../components/chat/GlobalVoiceInputIndicator";
import { HostedEmptyState } from "../components/HostedEmptyState";
import { useEnvironments } from "../state/environments";
import { WorkspaceChatBreadcrumb } from "./WorkspaceChatBreadcrumb";
import { WorkspaceHome } from "./WorkspaceHome";

const rootRoute = getRouteApi("__root__");
const WorkspaceAccount = lazy(() => import("./WorkspaceAccount"));

export function WorkspaceOutlet() {
  const isHome = useMatches({ select: (matches) => matches.at(-1)?.routeId === "/_chat/" });
  const inChat = useMatches({
    select: (matches) => matches.some((match) => match.routeId === "/_chat"),
  });
  const { authGateState } = rootRoute.useRouteContext();
  return (
    <>
      {isHome ? (
        <WorkspaceHomeRoute hosted={authGateState.status === "hosted-static"} />
      ) : (
        <Outlet />
      )}
      <WorkspaceChatBreadcrumb />
      {/* Stays mounted between Home and a chat, so a dictation survives the move. */}
      {inChat ? <GlobalVoiceInputIndicator hidden={!isHome} /> : null}
    </>
  );
}

export function WorkspaceHomeRoute({ hosted }: { readonly hosted: boolean }) {
  const { environments, isReady } = useEnvironments();
  if (hosted) {
    if (!isReady) return null;
    if (environments.length === 0) return <HostedEmptyState />;
  }
  return hasCloudPublicConfig() ? (
    <Suspense fallback={null}>
      <WorkspaceAccount>
        <WorkspaceHome />
      </WorkspaceAccount>
    </Suspense>
  ) : (
    <WorkspaceHome />
  );
}
