import { useWorkspaceDecisions } from "./WorkspaceDecisions";
import { decisionAnchor } from "./decisionQueue";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { projectKey } from "@t3tools/client-runtime/state/entities";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";

import { T, useGT } from "gt-react";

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

import { useState } from "react";
import { openCommandPalette } from "../commandPaletteBus";
import { CompactTime } from "./CompactTime";
import { SidebarTrigger } from "../components/ui/sidebar";
import { buildThreadRouteParams } from "../threadRoutes";
import { requestAnchor } from "./RequestQueue";
import { useWorkspace } from "./useWorkspace";
import { fridayComposerId, useWorkspaceDraft } from "./useWorkspaceDraft";

import { CompactSpaceLink } from "./WorkspaceRows";

function RailHeader() {
  const gt = useGT();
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
        <SidebarTrigger aria-label={gt`Toggle main sidebar`} data-home-rail-icon="" />
        <button
          type="button"
          data-home-rail-icon=""
          aria-label={gt`Search`}
          onClick={() => openCommandPalette()}
        >
          <SearchIcon />
        </button>
      </header>
      <div data-home-rail-quick="">
        <button type="button" disabled={!destination} onClick={focusFriday}>
          <ZapIcon />
          <T>Friday</T>
        </button>
        <button
          type="button"
          disabled={!destination || opening}
          aria-label={gt`New chat`}
          onClick={() => void start()}
        >
          <SquarePenIcon />
        </button>
      </div>
      <nav data-home-rail-nav="" aria-label={gt`Workspace`}>
        <Link to="/" activeOptions={{ exact: true }}>
          <HouseIcon />
          {gt({ context: "the home screen" })`Home`}
        </Link>
        <Link to="/spaces" activeOptions={{ exact: true }}>
          <LayoutGridIcon />
          <T>Spaces</T>
        </Link>
        <Link to="/pulse">
          <ActivityIcon />
          <T>Pulse</T>
        </Link>
        <button type="button" disabled={!destination || opening} onClick={() => void start("$")}>
          <BookOpenIcon />
          <T>Skills</T>
        </button>
      </nav>
      {error ? (
        <p data-home-composer-error="" role="alert">
          <T>Couldn’t start a new thread</T>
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
  const gt = useGT();
  const decisions = useWorkspaceDecisions(workspace.spaces);
  const needsMe =
    workspace.waiting.length + decisions.filter((row) => row.card.status === "open").length;
  const groups = workspace.spaces.some((space) => space.pinned)
    ? [
        {
          id: "pinned",
          label: gt`Pinned`,
          spaces: workspace.spaces.filter((space) => space.pinned),
        },
        {
          id: "other",
          label: gt`Other spaces`,
          spaces: workspace.spaces.filter((space) => !space.pinned),
        },
      ]
    : [{ id: "all", label: "", spaces: workspace.spaces }];

  return (
    <div data-home-rail-sections="">
      <details open>
        <summary>
          <ChevronDownIcon />
          <T>Needs me</T> {needsMe > 0 ? <b>{needsMe}</b> : null}
        </summary>
        {needsMe === 0 ? (
          <p data-home-rail-caught-up="">
            <T>All caught up</T>
          </p>
        ) : null}
        {workspace.waiting.map((request) => {
          const subtitle = (
            <>
              <i data-home-attention-dot="" aria-hidden="true" />
              <span>
                <strong>{request.thread.title}</strong>
                <small>
                  {request.project.title} ·{" "}
                  {request.kind === "approval" ? <T>needs your ok</T> : <T>asked a question</T>} ·{" "}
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
                {card.status === "sent" ? (
                  <>
                    {" "}
                    · <T>Sent</T>
                  </>
                ) : null}
              </small>
            </span>
          </Link>
        ))}
      </details>
      <details open>
        <summary>
          <ChevronDownIcon />
          <T>Spaces</T>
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
          <T>Recents</T>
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
