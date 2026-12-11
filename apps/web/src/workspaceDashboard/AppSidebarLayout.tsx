/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";

import { AppSidebarLayout as AppShell } from "../components/AppSidebarLayout";
import { threadShortcutContext } from "../components/Sidebar.logic";
import type { SidebarRouteReveal } from "../components/sidebar/routeReveal";
import {
  clampThreadSidebarWidth,
  resolveInitialThreadSidebarWidth,
  resolveThreadSidebarMaximumWidth,
  resolveThreadSidebarMinimumWidth,
  THREAD_MAIN_CONTENT_MIN_WIDTH,
  THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
} from "../components/threadSidebarWidth";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import {
  Sidebar,
  SidebarRail,
  SidebarTrigger,
  useMobileSidebarSheetMounted,
  useSidebar,
} from "../components/ui/sidebar";
import { isElectron } from "../env";
import { getLocalStorageItem, removeLocalStorageItem } from "../hooks/useLocalStorage";
import { useClientSettings } from "../hooks/useSettings";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { isRichTextBoldShortcut } from "../keybindings";
import { isTerminalFocused } from "../lib/terminalFocus";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { registerCommands, registerMenuAction } from "../shortcuts/dispatcher";
import { resolveThreadRouteRef } from "../threadRoutes";
import "./archivedShells";
import { WorkspaceDecisionsProvider } from "./WorkspaceDecisions";
import { WorkspaceOutlet } from "./WorkspaceOutlet";
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import "./workspaceDashboard.css";

const sidebarArea = workspaceAreaProps("sidebar", 0, "Threads");
// The brand row beside the desktop window's own buttons.
const BRAND_WIDTH = isElectron ? 240 : 0;

/** T3's app shell, with the dashboard's sidebar in place of T3's. */
export function AppSidebarLayout({
  children,
  showSidebar,
}: {
  readonly children: ReactNode;
  readonly showSidebar: boolean;
}) {
  return (
    <WorkspaceDecisionsProvider>
      <AppShell showSidebar={false}>
        <WorkspaceShell showSidebar={showSidebar}>
          <WorkspaceOutlet />
          {children}
        </WorkspaceShell>
      </AppShell>
    </WorkspaceDecisionsProvider>
  );
}

function WorkspaceShell({
  children,
  showSidebar,
}: {
  readonly children: ReactNode;
  readonly showSidebar: boolean;
}) {
  const { state } = useSidebar();
  const { shownTarget } = useShownThreadRouteTarget();
  const [routeReveal] = useState<SidebarRouteReveal>(() => ({
    observedKey: null,
    pendingKey: null,
  }));
  const { width, resizable, resetWidth } = useSidebarWidth();
  return (
    <div
      data-slot="sidebar-wrapper"
      data-sidebar-state={state}
      data-workspace-home={showSidebar ? "" : undefined}
      data-workspace-chat={shownTarget ? "" : undefined}
      className="group/sidebar-wrapper flex h-full min-h-0 w-full min-w-0"
      style={{ "--sidebar-width": `${width}px` } as CSSProperties}
    >
      {showSidebar ? (
        <Sidebar
          side="left"
          collapsible="offcanvas"
          data-app-sidebar=""
          {...sidebarArea}
          role="navigation"
          resizable={resizable}
        >
          <WorkspaceSidebar routeReveal={routeReveal} />
          <SidebarRail onDoubleClick={resetWidth} />
        </Sidebar>
      ) : null}
      {children}
      {showSidebar ? <SidebarToggle /> : null}
    </div>
  );
}

function subscribeToResize(onChange: () => void) {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

function useSidebarWidth() {
  const [chosen, setChosen] = useState(() => {
    try {
      return resolveInitialThreadSidebarWidth(
        getLocalStorageItem(THREAD_SIDEBAR_WIDTH_STORAGE_KEY, Schema.Finite),
      );
    } catch {
      return resolveInitialThreadSidebarWidth(null);
    }
  });
  const viewportWidth = useSyncExternalStore(subscribeToResize, () => window.innerWidth);
  const minWidth = resolveThreadSidebarMinimumWidth(
    BRAND_WIDTH,
    useClientSettings((settings) => settings.fontSizeInterface),
  );
  const maxWidth = resolveThreadSidebarMaximumWidth(viewportWidth, minWidth);
  return {
    width: clampThreadSidebarWidth(chosen, minWidth, maxWidth),
    resizable: {
      collapseOnResize: true,
      maxWidth,
      minWidth,
      shouldAcceptWidth: ({
        currentWidth,
        nextWidth,
        wrapper,
      }: {
        currentWidth: number;
        nextWidth: number;
        wrapper: HTMLElement;
      }) =>
        nextWidth <= currentWidth ||
        wrapper.clientWidth - nextWidth >= THREAD_MAIN_CONTENT_MIN_WIDTH,
      storageKey: THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
      onResize: setChosen,
    },
    resetWidth: () => {
      try {
        removeLocalStorageItem(THREAD_SIDEBAR_WIDTH_STORAGE_KEY);
      } catch {
        // Storage is blocked: the default still holds until the app closes.
      }
      setChosen(resolveInitialThreadSidebarWidth(null));
    },
  };
}

/** Brings a hidden sidebar back. While it is open, its own header holds the button. */
function SidebarToggle() {
  const router = useRouter();
  const { isMobile, open, toggleSidebar } = useSidebar();
  const sheetMounted = useMobileSidebarSheetMounted();
  const isOpen = open && !isMobile;
  const toggleRef = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands DOM focus to the sidebar's own button as it returns
  useLayoutEffect(() => {
    if (!isOpen || !toggleRef.current?.contains(document.activeElement)) return;
    document
      .querySelector<HTMLElement>('[data-app-sidebar] [data-sidebar="trigger"]')
      ?.focus({ preventScroll: true });
  }, [isOpen]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the sidebar's shortcut and desktop menu action with the window
  useEffect(() => {
    const disposers = [
      registerCommands(
        {
          "sidebar.toggle": (event) => {
            // A focused terminal owns Ctrl chords, such as tmux's Ctrl+B prefix.
            if (event.ctrlKey && isTerminalFocused()) return false;
            event.preventDefault();
            event.stopPropagation();
            toggleSidebar();
          },
        },
        {
          capture: true,
          // The composer claims Mod+B to bold selected text.
          when: (event) =>
            !(
              isRichTextBoldShortcut(event, window.getSelection()) &&
              event.target instanceof HTMLElement &&
              event.target.closest('[data-composer-rich-text="true"]')
            ),
          context: () => ({
            ...threadShortcutContext(
              resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {}),
            ),
            usagePageOpen: router.state.location.pathname === "/usage",
          }),
        },
      ),
      registerMenuAction("sidebar.toggle", toggleSidebar),
    ];
    return () => {
      for (const dispose of disposers) dispose();
    };
  }, [router, toggleSidebar]);

  if (sheetMounted) return null;
  return (
    <div ref={toggleRef} data-workspace-sidebar-toggle="" data-hidden={isOpen || undefined}>
      <SharedTooltipTrigger
        render={
          <SidebarTrigger
            aria-label="Toggle main sidebar"
            aria-hidden={isOpen || undefined}
            tabIndex={isOpen ? -1 : undefined}
          />
        }
        label="Toggle main sidebar"
        side="bottom"
      />
    </div>
  );
}
