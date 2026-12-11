/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { ThreadRows } from "./WorkspaceThreadRows";
import {
  ProjectDecision,
  useHiddenDecisions,
  useWorkspaceDecisions,
  WorkspaceDecisionTrouble,
} from "./WorkspaceDecisions";

import { decisionAnchor } from "./decisionQueue";
import { projectKey } from "@t3tools/client-runtime/state/entities";
import { Link } from "@tanstack/react-router";

import { useContext } from "react";
import { AccountGivenNameContext } from "./accountGivenName";
import { NoProjectsHero } from "../components/NoProjectsHero";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { SidebarInset } from "../components/ui/sidebar";
import { isElectron } from "../env";
import { useNowMinute } from "../hooks/useNowMinute";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { RequestQueue, requestAnchor } from "./RequestQueue";

import { useWorkspace } from "./useWorkspace";
import { SpaceMark, CompactSpaceLink, SectionHeading } from "./WorkspaceRows";

import { FridayComposer } from "./WorkspaceComposer";
import { jumpToRequest } from "./jumpToRequest";

const smallNumbers = "Zero One Two Three Four Five Six Seven Eight Nine Ten".split(" ");

export function WorkspaceHome() {
  const name = useContext(AccountGivenNameContext) || import.meta.env.VITE_WORKSPACE_OWNER;
  const { workspace, bootstrapped, showHidden } = useWorkspace();
  const { spaces, waiting, running } = workspace;
  const hiddenDecisions = useHiddenDecisions();
  const hiddenCount = workspace.hiddenCount + hiddenDecisions.count;
  const hour = new Date(useNowMinute() + "Z").getHours();
  const greeting =
    hour < 12
      ? name
        ? "Good morning,"
        : "Good morning"
      : hour < 17
        ? name
          ? "Good afternoon,"
          : "Good afternoon"
        : name
          ? "Good evening,"
          : "Good evening";
  const activeSpaces = spaces.filter((space) => !space.quiet);
  const decisions = useWorkspaceDecisions(spaces);
  const openDecisions = decisions.filter((row) => row.card.status === "open");
  const ready = waiting.length + openDecisions.length;
  const readyCount = smallNumbers[ready] ?? ready;
  const readyText =
    ready === 1
      ? `${readyCount} thing is ready for you.`
      : `${readyCount} things are ready for you.`;

  if (spaces.length === 0 && waiting.length === 0 && hiddenCount === 0)
    return bootstrapped ? <NoProjectsHero /> : null;

  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, "Home")}
      role="main"
      data-workspace-home-shell=""
    >
      <div data-workspace-home-canvas="">
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <div data-workspace-home-scroll="">
          <div data-workspace-home-grid="">
            <div data-workspace-home-overview="">
              <header>
                <h1>
                  {greeting}
                  {name && <span>{name}</span>}
                </h1>
                <p>
                  Checked across your spaces, PRs, and machines.
                  <br />
                  <span>{readyText}</span>
                </p>
              </header>
              {ready > 0 ? (
                <ul data-home-request-index="" aria-label="Needs me">
                  {waiting.map((request) => (
                    <li key={requestAnchor(request)}>
                      <button type="button" onClick={() => jumpToRequest(request)}>
                        <span data-home-project-mark="">
                          <SpaceMark project={request.project} />
                        </span>
                        {request.thread.title}
                      </button>
                    </li>
                  ))}
                  {openDecisions.map(({ card, space }) => (
                    <li key={card.key}>
                      <button
                        type="button"
                        onClick={() => {
                          const target = document.getElementById(decisionAnchor(card));
                          target?.focus({ preventScroll: true });
                          target?.scrollIntoView({ block: "nearest" });
                        }}
                      >
                        <span data-home-project-mark="">
                          <SpaceMark project={space.project} />
                        </span>
                        {card.title}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              <section data-home-active-spaces="">
                <header>
                  <h2>{activeSpaces.length > 0 ? "Active spaces" : "Recent spaces"}</h2>
                  <Link to="/spaces">All spaces</Link>
                </header>
                {(activeSpaces.length > 0 ? activeSpaces : spaces).slice(0, 4).map((space) => (
                  <CompactSpaceLink key={projectKey(space.ref)} space={space} showActivity />
                ))}
              </section>
            </div>
            <section data-workspace-home-requests="" aria-label="Needs me">
              <WorkspaceDecisionTrouble />
              {waiting.length > 0 && <RequestQueue requests={waiting} />}
              {decisions.map(({ card, space, thread, actions }) => (
                <ProjectDecision
                  key={card.key}
                  card={card}
                  space={space}
                  actions={actions}
                  threadLabel={thread.title}
                  mark={<SpaceMark project={space.project} />}
                />
              ))}
              {ready === 0 && decisions.length === 0 && (
                <p data-home-empty-requests="">No pending requests</p>
              )}
              {hiddenCount > 0 ? (
                <button
                  type="button"
                  data-home-show-hidden=""
                  onClick={() => {
                    showHidden();
                    hiddenDecisions.showAll?.();
                  }}
                >
                  {`Show hidden (${hiddenCount})`}
                </button>
              ) : null}
            </section>
            {running.length > 0 ? (
              <section className="col-span-full">
                <SectionHeading>Running chats</SectionHeading>
                <ThreadRows rows={running} showProject />
              </section>
            ) : null}
          </div>
        </div>
        <FridayComposer />
      </div>
    </SidebarInset>
  );
}
