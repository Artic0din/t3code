import type { ReactNode } from "react";
import { WorkspacePageContainer } from "../components/WorkspacePageContainer";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { SidebarInset } from "../components/ui/sidebar";
import { isElectron } from "../env";
import { workspaceAreaProps } from "../lib/workspaceFocus";

export function DashboardPage({
  title,
  composer,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
  readonly composer?: ReactNode;
}) {
  return (
    <SidebarInset
      {...workspaceAreaProps("space", 1, title)}
      role="main"
      className="relative h-dvh min-h-0 min-w-0 overflow-hidden overscroll-y-none"
    >
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <div
        data-space-scroll=""
        className="@container min-h-0 flex-1 overflow-y-auto text-foreground overscroll-y-contain"
      >
        <WorkspacePageContainer
          width="readable"
          className="gap-8 pt-8 @min-[48rem]:px-10 @min-[48rem]:pt-10"
        >
          {children}
          {composer ? <div data-space-composer-clearance="" aria-hidden /> : null}
        </WorkspacePageContainer>
      </div>
      {composer}
    </SidebarInset>
  );
}
