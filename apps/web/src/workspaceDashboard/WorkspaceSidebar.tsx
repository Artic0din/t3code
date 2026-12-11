import ThreadSidebar from "../components/Sidebar";
import type { SidebarRouteReveal } from "../components/sidebar/routeReveal";
import { resolveSidebarRowLayout } from "../components/sidebar/sidebarRowLayout";
import { useSidebar } from "../components/ui/sidebar";
import { useWorkspaceRail } from "./WorkspaceDashboard";
import { WorkspaceRailFooter } from "./WorkspaceRailFooter";

// The rail lists chats as one-line titles.
const RAIL_ROW_LAYOUT = resolveSidebarRowLayout({
  top: ["title:truncate", "time"],
  hidden: [
    "projectIcon",
    "projectName",
    "environment",
    "branch",
    "terminals",
    "pullRequest",
    "issues",
    "agents",
    "subagents",
  ],
});
export function WorkspaceSidebar({ routeReveal }: { readonly routeReveal: SidebarRouteReveal }) {
  const rail = useWorkspaceRail();
  const { isMobile, setOpenMobile } = useSidebar();
  return (
    <div
      data-workspace-home-rail=""
      onClick={(event) => {
        const { currentTarget, target } = event;
        if (!isMobile || !(target instanceof Element) || !currentTarget.contains(target)) return;
        if (
          target.closest(
            "a, :is([data-home-rail-brand], [data-home-rail-quick], [data-home-rail-nav]) button",
          )
        )
          setOpenMobile(false);
      }}
    >
      <ThreadSidebar
        routeReveal={routeReveal}
        rail={{ ...rail, rowLayout: RAIL_ROW_LAYOUT, footer: <WorkspaceRailFooter /> }}
      />
    </div>
  );
}
