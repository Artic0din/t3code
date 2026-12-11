import type { ReactNode } from "react";

import { AppSidebarLayout } from "../components/AppSidebarLayout";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { WorkspaceDecisionsProvider } from "./WorkspaceDecisions";
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import "@fontsource-variable/newsreader/opsz.css";
import "@fontsource-variable/commissioner";
import "./workspaceDashboard.css";

export function WorkspaceShell({
  children,
  showSidebar,
}: {
  readonly children: ReactNode;
  readonly showSidebar: boolean;
}) {
  const { shownTarget } = useShownThreadRouteTarget();
  return (
    <WorkspaceDecisionsProvider>
      <AppSidebarLayout
        showSidebar={showSidebar}
        sidebar={WorkspaceSidebar}
        sidebarAttributes={{
          "data-workspace-home": showSidebar ? "" : undefined,
          "data-workspace-chat": shownTarget ? "" : undefined,
        }}
        hasInlineTrigger
      >
        {children}
      </AppSidebarLayout>
    </WorkspaceDecisionsProvider>
  );
}
