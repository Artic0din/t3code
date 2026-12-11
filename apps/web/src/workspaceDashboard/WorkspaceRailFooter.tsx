import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { KeyboardIcon, SettingsIcon } from "lucide-react";

import { SidebarChromeFooter } from "../components/sidebar/SidebarChrome";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem, useSidebarMobile } from "../components/ui/sidebar";

export function WorkspaceRailFooter() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  function openSettings(to: "/settings" | "/settings/keybindings") {
    if (isMobile) setOpenMobile(false);
    void navigate({ to });
  }
  const shortcuts = gt`Keyboard shortcuts`;
  return (
    <SidebarChromeFooter
      settings={
        <SidebarMenuItem className="min-w-0 flex-1">
          <SidebarMenuButton onClick={() => openSettings("/settings")}>
            <SettingsIcon />
            <span>{gt`Settings`}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      }
      extraUtility={
        <SidebarMenuItem className="shrink-0">
          <SharedTooltipTrigger
            render={
              <SidebarMenuButton
                aria-label={shortcuts}
                onClick={() => openSettings("/settings/keybindings")}
                size="icon"
              >
                <KeyboardIcon />
              </SidebarMenuButton>
            }
            label={shortcuts}
          />
        </SidebarMenuItem>
      }
    />
  );
}
