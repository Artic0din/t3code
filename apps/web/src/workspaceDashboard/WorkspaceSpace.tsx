import { type ScopedProjectRef, resolveEnvironmentMachineKind } from "@t3tools/contracts";
import { type Space, spaceHolds } from "./model";
import { latestMessage, ThreadRows } from "./WorkspaceThreadRows";
import { ProjectDecision, useWorkspaceDecisions } from "./WorkspaceDecisions";

import { decisionAnchor } from "./decisionQueue";
import { SpaceCatchUp, SpaceFiles, SpaceMeetings, useSpaceResources } from "./spaceResources";

import { SpaceAutomations } from "./SpaceAutomations";
import { useSpaceMenu } from "./useSpaceMenu";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { projectKey } from "@t3tools/client-runtime/state/entities";

import { Link, useLocation } from "@tanstack/react-router";

import { T, part, plural, useGT } from "gt-react";

import { ArrowRightIcon, PinIcon, PinOffIcon, SettingsIcon } from "lucide-react";

import { useState } from "react";
import { EnvironmentMachineIcon } from "../components/EnvironmentMachineIcon";
import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";
import { Button } from "../components/ui/button";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { useEnvironments } from "../state/environments";
import { buildThreadRouteParams } from "../threadRoutes";

import { RequestQueue } from "./RequestQueue";
import { useWorkspace } from "./useWorkspace";
import { SpaceMark, SectionHeading } from "./WorkspaceRows";

import { FridayComposer } from "./WorkspaceComposer";
import { DashboardPage } from "./WorkspaceSpaceLayout";

export function WorkspaceSpace({ projectRef }: { readonly projectRef: ScopedProjectRef }) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const [selected, setSelected] = useState({ key: "", hash: "", tab: "overview" });
  const resources = useSpaceResources(projectRef, {
    feedPath: import.meta.env.VITE_WORKSPACE_SPACE_FEED_PATH,
  });
  const { workspace, bootstrapped } = useWorkspace();
  const focusedRequest = useLocation({ select: (location) => location.hash });
  const key = projectKey(projectRef);
  const space = workspace.spaces.find((candidate) => spaceHolds(candidate, projectRef));
  const machines = environments.filter((environment) =>
    space?.copies.some((copy) => copy.environmentId === environment.environmentId),
  );
  const decisions = useWorkspaceDecisions(space ? [space] : []);

  if (!space && !bootstrapped) return null;

  const title = space?.project.title ?? gt`Space unavailable`;
  const lead = space?.lead;
  const leadMessage = lead ? latestMessage(lead) : undefined;
  const chats = space ? [...(lead ? [lead] : []), ...space.leadChildren, ...space.otherChats] : [];
  const pullRequests = space?.openPullRequests ?? [];
  const openDecisions = decisions.filter((row) => row.card.status === "open").length;
  const counts: Readonly<Record<string, number>> = {
    chats: chats.length,
    prs: pullRequests.length,
    files: resources.status === "ready" ? resources.data.files.length : 0,
    meetings: resources.status === "ready" ? resources.data.meetings.length : 0,
  };
  const tab = selected.key === key && selected.hash === focusedRequest ? selected.tab : "overview";
  const tabs: ReadonlyArray<readonly [string, string]> = [
    ["overview", gt`Overview`],
    ["chats", gt`Chats`],
    ["prs", gt`PRs`],
    ["files", gt`Files`],
    ["meetings", gt`Meetings`],
    ["automations", gt`Automations`],
  ];
  return (
    <DashboardPage
      title={title}
      composer={space ? <FridayComposer key={key} projectRef={projectRef} /> : undefined}
    >
      <div data-space-detail="">
        <header data-space-heading="">
          <div data-space-title="">
            <h1>
              {space && <SpaceMark project={space.project} />}
              {title}
            </h1>
            {space && <SpaceActions space={space} />}
          </div>
          {space && (
            <p data-space-chips="">
              {space.pinned && (
                <small>
                  <T>Pinned</T>
                </small>
              )}
              {machines.map((machine) => (
                <small key={machine.environmentId}>
                  <EnvironmentMachineIcon
                    kind={resolveEnvironmentMachineKind(machine.serverConfig)}
                    aria-hidden
                  />
                  {machine.label}
                </small>
              ))}
              {pullRequests.length > 0 && (
                <small>
                  {gt`${plural(
                    { count: pullRequests.length },
                    {
                      one: part`${{ count: pullRequests.length }} PR`,
                      other: part`${{ count: pullRequests.length }} PRs`,
                    },
                  )}`}
                </small>
              )}
            </p>
          )}
        </header>
        {space && (
          <nav data-space-tabs="" aria-label={gt`Space sections`}>
            {tabs.map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={tab === id}
                onClick={() => setSelected({ key, hash: focusedRequest, tab: id })}
              >
                {label}
                {counts[id] ? <small>{counts[id]}</small> : null}
              </button>
            ))}
          </nav>
        )}
        {tab === "overview" && lead && (
          <SpaceCatchUp
            title={lead.thread.title}
            catchUp={
              (resources.status === "ready" ? resources.data.catchUp : undefined) ??
              (leadMessage?.role === "assistant" ? leadMessage : undefined)
            }
            needsMe={space.waiting.length + openDecisions > 0}
            link={
              <Link to="/$environmentId/$threadId" params={buildThreadRouteParams(lead.ref)}>
                <T>Open lead chat</T>
                <ArrowRightIcon aria-hidden />
              </Link>
            }
          />
        )}
        {tab === "overview" && space && !lead && (
          <p>
            <T>Pin a thread to set a lead.</T>
          </p>
        )}
        {tab === "files" && <SpaceFiles resources={resources} />}
        {tab === "meetings" && <SpaceMeetings resources={resources} />}
        {tab === "automations" &&
          space?.copies.map((copy) => {
            const ref = scopeProjectRef(copy.environmentId, copy.id);
            return (
              <SpaceAutomations
                key={projectKey(ref)}
                project={ref}
                machine={
                  machines.length > 1
                    ? machines.find((machine) => machine.environmentId === copy.environmentId)
                        ?.label
                    : undefined
                }
              />
            );
          })}
        {tab === "chats" && chats.length === 0 && (
          <p>
            <T>No active chats</T>
          </p>
        )}
        {tab === "prs" && pullRequests.length === 0 && (
          <p>
            <T>No open pull requests</T>
          </p>
        )}
        {tab === "overview" && space && (space.waiting.length > 0 || decisions.length > 0) ? (
          <section>
            <SectionHeading count={space.waiting.length + openDecisions}>
              <T>Waiting on you</T>
            </SectionHeading>
            <RequestQueue requests={space.waiting} focusedRequest={focusedRequest} />
            {decisions.map(({ card, thread, actions }) => (
              <ProjectDecision
                key={card.key}
                card={card}
                space={space}
                actions={actions}
                threadLabel={thread.title}
                focused={focusedRequest === decisionAnchor(card)}
                mark={<SpaceMark project={space.project} />}
              />
            ))}
          </section>
        ) : null}
        {(tab === "overview" || tab === "chats") && chats.length > 0 ? (
          <section>
            <SectionHeading count={chats.length}>
              <T>Chats</T>
              {tab === "overview" ? (
                <button
                  type="button"
                  data-space-view-all=""
                  onClick={() => setSelected({ key, hash: focusedRequest, tab: "chats" })}
                >
                  <T>View all</T>
                </button>
              ) : null}
            </SectionHeading>
            <ThreadRows rows={tab === "overview" ? chats.slice(0, 5) : chats} lead={lead} />
          </section>
        ) : null}
        {(tab === "overview" || tab === "prs") && pullRequests.length > 0 ? (
          <section>
            <SectionHeading count={pullRequests.length}>
              <T>Open PRs</T>
            </SectionHeading>
            <ul data-space-rows="">
              {pullRequests.map(({ projectRef, link }) => (
                <li key={link.url}>
                  <Link
                    to="/pull-requests"
                    search={{
                      state: "open",
                      involvement: "all",
                      repository: link.repository,
                      number: link.number,
                      selectedHost: link.host,
                      selectedProjectId: projectRef.projectId,
                      selectedEnvironmentId: projectRef.environmentId,
                    }}
                  >
                    <PullRequestGlyph.pullRequest aria-hidden data-tone="added" />
                    <span>
                      <strong>{link.snapshot?.title ?? link.repository}</strong>
                      <small data-mono="">
                        {link.repository} · #{link.number}
                      </small>
                    </span>
                    {link.snapshot?.additions !== undefined &&
                    link.snapshot.deletions !== undefined ? (
                      <small data-mono="">
                        <i data-tone="added">+{link.snapshot.additions}</i>{" "}
                        <i data-tone="removed">−{link.snapshot.deletions}</i>
                      </small>
                    ) : null}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </DashboardPage>
  );
}

function SpaceActions({ space }: { readonly space: Space }) {
  const gt = useGT();
  const { canPin, togglePin, openSettings } = useSpaceMenu(space);
  const name = space.project.title;
  const pinLabel = space.pinned ? gt`Unpin ${{ name }}` : gt`Pin ${{ name }}`;
  const settingsLabel = gt`Project settings`;
  return (
    <div data-space-actions="">
      {canPin && (
        <SharedTooltipTrigger
          label={pinLabel}
          render={
            <Button size="icon-sm" variant="ghost-muted" aria-label={pinLabel} onClick={togglePin}>
              {space.pinned ? <PinOffIcon /> : <PinIcon />}
            </Button>
          }
        />
      )}
      <SharedTooltipTrigger
        label={settingsLabel}
        render={
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={settingsLabel}
            onClick={openSettings}
          >
            <SettingsIcon />
          </Button>
        }
      />
    </div>
  );
}

/** The opening line of a chat's latest message, without Markdown marks. */
