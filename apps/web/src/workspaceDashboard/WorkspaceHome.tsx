/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { ThreadRows } from "./WorkspaceThreadRows";
import {
  ProjectDecision,
  UnsentDecisionReply,
  useDismissals,
  useHiddenDecisions,
  useUnsentDecisionReplies,
  WorkspaceDecisionTrouble,
} from "./WorkspaceDecisions";

import { decisionAnchor } from "./decisionQueue";
import { projectKey } from "@t3tools/client-runtime/state/entities";
import { Link } from "@tanstack/react-router";
import { CheckIcon, InboxIcon } from "lucide-react";

import { useContext } from "react";
import { AccountGivenNameContext } from "./accountGivenName";
import { NoProjectsHero } from "../components/NoProjectsHero";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { SidebarInset } from "../components/ui/sidebar";
import { isElectron } from "../env";
import { useNowMinute } from "../hooks/useNowMinute";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { requestCardId } from "./dismissals";
import { RequestQueue, requestAnchor } from "./RequestQueue";

import { inRequestOrder, type HandledRequest } from "./requestOutcomes";
import { useUndelivered } from "./RequestReceipt";
import { useNeedsMe } from "./useNeedsMe";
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
  const dismissals = useDismissals();
  const hiddenCount = workspace.hidden.length + hiddenDecisions.count;
  const today = new Date(useNowMinute() + "Z");
  const hour = today.getHours();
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
  const { decisions, requests, count: ready, complete } = useNeedsMe(workspace);
  const unsentReplies = useUnsentDecisionReplies(decisions);
  const index = inRequestOrder([...requests.waiting, ...requests.handled]);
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
            <header data-home-day="">
              <div>
                <h1>
                  {greeting}
                  {name && <span> {name}</span>}
                </h1>
                <p>
                  <span>{readyText}</span>
                  {!complete && <span> Some sources haven’t been checked yet.</span>}
                </p>
              </div>
              <time dateTime={today.toISOString()}>
                <span>{today.toLocaleDateString(undefined, { weekday: "long" })}</span>
                {today.toLocaleDateString(undefined, { day: "numeric", month: "long" })}
              </time>
            </header>
            <section data-workspace-home-requests="" aria-label="Needs me">
              <h2 data-home-queue-title="">
                <InboxIcon aria-hidden="true" /> Needs me <span>{ready}</span>
              </h2>
              <WorkspaceDecisionTrouble />
              <RequestQueue requests={waiting} showsReceipt={() => true} />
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
              {unsentReplies.map(([key, send]) => (
                <UnsentDecisionReply key={key} cardKey={key} send={send} />
              ))}
              {complete &&
                index.length + requests.unsent.length + decisions.length + unsentReplies.length ===
                  0 && <p data-home-empty-requests="">No pending requests</p>}
              {hiddenCount > 0 ? (
                <button
                  type="button"
                  data-home-show-hidden=""
                  onClick={() => {
                    showHidden();
                    dismissals?.restore(new Set(workspace.hidden.map(requestCardId)));
                    hiddenDecisions.showAll?.();
                  }}
                >
                  {`Show hidden (${hiddenCount})`}
                </button>
              ) : null}
            </section>
            <div data-workspace-home-overview="">
              {index.length + decisions.length > 0 ? (
                <section data-home-shortcuts="">
                  <h2>Jump to request</h2>
                  <ul data-home-request-index="" aria-label="Needs me">
                    {index.map((row) =>
                      "status" in row ? (
                        row.status === "dismissed" || row.status === "handled" ? (
                          <HandledItem key={row.key} title={row.title} />
                        ) : (
                          <AnsweredItem key={row.key} outcome={row} />
                        )
                      ) : (
                        <li key={requestAnchor(row)}>
                          <button type="button" onClick={() => jumpToRequest(row)}>
                            <span data-home-project-mark="">
                              <SpaceMark project={row.project} />
                            </span>
                            {row.thread.title}
                          </button>
                        </li>
                      ),
                    )}
                    {decisions.map(({ card, space }) =>
                      card.status === "sent" ? (
                        <HandledItem key={card.key} title={card.title} />
                      ) : (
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
                      ),
                    )}
                  </ul>
                </section>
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
              {running.length > 0 ? (
                <section data-home-running="">
                  <SectionHeading>Running chats</SectionHeading>
                  <ThreadRows rows={running} showProject />
                </section>
              ) : null}
            </div>
          </div>
        </div>
        <FridayComposer />
      </div>
    </SidebarInset>
  );
}

function AnsweredItem({ outcome }: { readonly outcome: HandledRequest }) {
  const undelivered = useUndelivered(outcome);
  const unsure = outcome.status === "sending" || outcome.status === "unconfirmed";
  return undelivered || unsure ? <li>{outcome.title}</li> : <HandledItem title={outcome.title} />;
}

function HandledItem({ title }: { readonly title: string }) {
  return (
    <li data-handled="">
      <CheckIcon aria-hidden />
      <s>{title}</s>
    </li>
  );
}
