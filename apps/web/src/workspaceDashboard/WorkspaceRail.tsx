/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { useWorkspaceDecisions } from "./WorkspaceDecisions";
import { decisionAnchor } from "./decisionQueue";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { projectKey } from "@t3tools/client-runtime/state/entities";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";

import {
  ActivityIcon,
  BookOpenIcon,
  ChevronDownIcon,
  HouseIcon,
  LayoutGridIcon,
  SearchIcon,
  SquarePenIcon,
  ZapIcon,
} from "lucide-react";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { openCommandPalette } from "../commandPaletteBus";
import { CompactTime } from "./CompactTime";
import { SidebarTrigger, useSidebar } from "../components/ui/sidebar";
import { buildThreadRouteParams } from "../threadRoutes";
import { requestAnchor } from "./RequestQueue";
import { useWorkspace } from "./useWorkspace";
import { fridayComposerId, useWorkspaceDraft } from "./useWorkspaceDraft";

import { CompactSpaceLink } from "./WorkspaceRows";

/** T3's own toggle is hidden while this one shows, so focus moves to whichever is in use. */
function RailToggle() {
  const { open, isMobile, onCollapse } = useSidebar();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const heldFocusRef = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads focus before the collapsing sidebar turns inert and drops it
  useEffect(
    () =>
      onCollapse(() => {
        const sidebar = toggleRef.current?.closest('[data-slot="sidebar"]');
        heldFocusRef.current = sidebar?.contains(document.activeElement) ?? false;
      }),
    [onCollapse],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus once the toggle taking over can receive it
  useLayoutEffect(() => {
    const heldFocus = heldFocusRef.current;
    heldFocusRef.current = false;
    if (isMobile) return;
    const outer = document.querySelector<HTMLElement>(
      '[data-sidebar-control] [data-sidebar="trigger"]',
    );
    if (!open) {
      if (heldFocus) outer?.focus({ preventScroll: true });
    } else if (outer !== null && outer === document.activeElement) {
      toggleRef.current?.focus({ preventScroll: true });
    }
  }, [isMobile, open]);
  return <SidebarTrigger ref={toggleRef} aria-label="Toggle main sidebar" data-home-rail-icon="" />;
}

function RailHeader() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigate = useNavigate();
  const { destination, openDraft } = useWorkspaceDraft();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState(false);
  async function start(prompt?: string) {
    if (opening) return;
    setOpening(true);
    setError(false);
    try {
      if (!(await openDraft(prompt))) setError(true);
    } catch {
      setError(true);
    }
    setOpening(false);
  }

  function focusFriday() {
    if (pathname === "/") {
      document.getElementById(fridayComposerId)?.focus();
      return;
    }
    void navigate({ to: "/", hash: fridayComposerId });
  }

  return (
    <>
      <header data-home-rail-brand="">
        <Link to="/" aria-label="T3 Code" data-home-wordmark="">
          <b>T3</b>
          <i>custom</i>
        </Link>
        <RailToggle />
        <button
          type="button"
          data-home-rail-icon=""
          aria-label="Search"
          onClick={() => openCommandPalette()}
        >
          <SearchIcon />
        </button>
      </header>
      <div data-home-rail-quick="">
        <button type="button" disabled={!destination} onClick={focusFriday}>
          <ZapIcon />
          Friday
        </button>
        <button
          type="button"
          disabled={!destination || opening}
          aria-label="New chat"
          onClick={() => void start()}
        >
          <SquarePenIcon />
        </button>
      </div>
      <nav data-home-rail-nav="" aria-label="Workspace">
        <Link to="/" activeOptions={{ exact: true }}>
          <HouseIcon />
          Home
        </Link>
        <Link to="/spaces" activeOptions={{ exact: true }}>
          <LayoutGridIcon />
          Spaces
        </Link>
        <Link to="/pulse">
          <ActivityIcon />
          Pulse
        </Link>
        <button type="button" disabled={!destination || opening} onClick={() => void start("$")}>
          <BookOpenIcon />
          Skills
        </button>
      </nav>
      {error ? (
        <p data-home-composer-error="" role="alert">
          Couldn’t start a new thread
        </p>
      ) : null}
    </>
  );
}

function RailSections({
  workspace,
}: {
  readonly workspace: ReturnType<typeof useWorkspace>["workspace"];
}) {
  const decisions = useWorkspaceDecisions(workspace.spaces);
  const needsMe =
    workspace.waiting.length + decisions.filter((row) => row.card.status === "open").length;
  const groups = workspace.spaces.some((space) => space.pinned)
    ? [
        {
          id: "pinned",
          label: "Pinned",
          spaces: workspace.spaces.filter((space) => space.pinned),
        },
        {
          id: "other",
          label: "Other spaces",
          spaces: workspace.spaces.filter((space) => !space.pinned),
        },
      ]
    : [{ id: "all", label: "", spaces: workspace.spaces }];

  return (
    <div data-home-rail-sections="">
      <details open>
        <summary>
          <ChevronDownIcon />
          Needs me {needsMe > 0 ? <b>{needsMe}</b> : null}
        </summary>
        {needsMe === 0 ? <p data-home-rail-caught-up="">All caught up</p> : null}
        {workspace.waiting.map((request) => {
          const subtitle = (
            <>
              <i data-home-attention-dot="" aria-hidden="true" />
              <span>
                <strong>{request.thread.title}</strong>
                <small>
                  {request.project.title} ·{" "}
                  {request.kind === "approval" ? "needs your ok" : "asked a question"} ·{" "}
                  <CompactTime timestamp={request.since} />
                </small>
              </span>
            </>
          );
          const anchor = requestAnchor(request);
          if (request.kind === "question") {
            return (
              <Link
                data-home-rail-request=""
                key={anchor}
                to="/$environmentId/$threadId"
                params={buildThreadRouteParams(request.ref)}
              >
                {subtitle}
              </Link>
            );
          }
          const space = workspace.spaces.find((candidate) => candidate.waiting.includes(request));
          return space ? (
            <Link
              data-home-rail-request=""
              key={anchor}
              to="/spaces/$environmentId/$projectId"
              params={space.ref}
              hash={anchor}
            >
              {subtitle}
            </Link>
          ) : (
            <Link
              data-home-rail-request=""
              key={anchor}
              to="/$environmentId/$threadId"
              params={buildThreadRouteParams(request.ref)}
            >
              {subtitle}
            </Link>
          );
        })}
        {decisions.map(({ card, space }) => (
          <Link
            key={card.key}
            data-home-rail-request=""
            to="/spaces/$environmentId/$projectId"
            params={space.ref}
            hash={decisionAnchor(card)}
          >
            {card.status === "open" ? <i data-home-attention-dot="" aria-hidden="true" /> : null}
            <span>
              <strong>{card.title}</strong>
              <small>
                {space.project.title}
                {card.status === "sent" ? <> · Sent</> : null}
              </small>
            </span>
          </Link>
        ))}
      </details>
      <details open>
        <summary>
          <ChevronDownIcon />
          Spaces
        </summary>
        {groups
          .filter((group) => group.spaces.length > 0)
          .map((group) => (
            <div key={group.id}>
              {group.label ? <p data-home-rail-space-label="">{group.label}</p> : null}
              {group.spaces.map((space) => (
                <CompactSpaceLink key={projectKey(space.ref)} space={space} />
              ))}
            </div>
          ))}
      </details>
      {/* T3's own thread list follows as this section's rows, so it keeps its menus and dragging. */}
      <details open data-home-rail-recents="">
        <summary>
          <ChevronDownIcon />
          Recents
        </summary>
      </details>
    </div>
  );
}

/** The workspace's part of the app sidebar. T3's thread list fills in Recents. */
export function useWorkspaceRail() {
  const { workspace } = useWorkspace();
  return {
    header: <RailHeader />,
    sections: <RailSections workspace={workspace} />,
    // A lead chat is listed once, under its Space.
    leadKeys: new Set(
      workspace.spaces.flatMap((space) => (space.lead ? [scopedThreadKey(space.lead.ref)] : [])),
    ),
  };
}
