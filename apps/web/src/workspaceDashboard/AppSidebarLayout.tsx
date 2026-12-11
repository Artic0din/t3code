import type { ReactNode } from "react";

import { AppSidebarLayout as ThreadSidebarLayout } from "../components/AppSidebarLayout";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { WorkspaceDecisionsProvider } from "./WorkspaceDecisions";
import { WorkspaceOutlet } from "./WorkspaceOutlet";
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import "./workspaceDashboard.css";

export function AppSidebarLayout({
  children,
  showSidebar,
}: {
  readonly children: ReactNode;
  readonly showSidebar: boolean;
}) {
  const { shownTarget } = useShownThreadRouteTarget();
  return (
    <WorkspaceDecisionsProvider>
      <ThreadSidebarLayout
        showSidebar={showSidebar}
        sidebar={WorkspaceSidebar}
        sidebarAttributes={{
          "data-workspace-home": showSidebar ? "" : undefined,
          "data-workspace-chat": shownTarget ? "" : undefined,
        }}
      >
        <WorkspaceOutlet />
        {children}
      </ThreadSidebarLayout>
    </WorkspaceDecisionsProvider>
  );
}
