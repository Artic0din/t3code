import { SearchIcon } from "lucide-react";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../components/ui/input-group";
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
          width="wide"
          className="gap-8 pt-8 @min-[48rem]:px-10 @min-[48rem]:pt-10"
        >
          {children}
        </WorkspacePageContainer>
      </div>
      {composer}
    </SidebarInset>
  );
}

export function WorkspaceSearch({
  label,
  value,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <InputGroup>
      <InputGroupAddon>
        <SearchIcon aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value) {
            event.stopPropagation();
            onChange("");
          }
        }}
      />
    </InputGroup>
  );
}
