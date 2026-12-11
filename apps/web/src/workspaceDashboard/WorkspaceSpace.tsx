/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { type ScopedProjectRef, resolveEnvironmentMachineKind } from "@t3tools/contracts";
import { type Space, spaceHolds } from "./model";
import { ThreadRows } from "./WorkspaceThreadRows";
import { ProjectDecision, useWorkspaceDecisions } from "./WorkspaceDecisions";

import { decisionAnchor } from "./decisionQueue";
import { LeadCatchUp, SpaceFiles, SpaceMeetings, useSpaceResources } from "./spaceResources";

import { useSpaceInventory } from "./spaceResources/useSpaceInventory";
import { SpaceAutomations, useSpaceAutomations } from "./SpaceAutomations";
import { useSpaceMenu } from "./useSpaceMenu";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { projectKey } from "@t3tools/client-runtime/state/entities";

import { Link, useLocation } from "@tanstack/react-router";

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
  const { environments } = useEnvironments();
  const [selected, setSelected] = useState({ key: "", hash: "", tab: "overview" });
  const { workspace, bootstrapped } = useWorkspace();
  const focusedRequest = useLocation({ select: (location) => location.hash });
  const key = projectKey(projectRef);
  const space = workspace.spaces.find((candidate) => spaceHolds(candidate, projectRef));
  const lead = space?.lead;
  const copies = space?.copies.map((copy) => {
    const repository = copy.repositoryIdentity?.canonicalKey;
    return {
      ...scopeProjectRef(copy.environmentId, copy.id),
      ...(repository ? { repository } : {}),
    };
  });
  const catchUpProject = lead && scopeProjectRef(lead.ref.environmentId, lead.thread.projectId);
  const resources = useSpaceResources(projectRef, {
    feedPath: import.meta.env.VITE_WORKSPACE_SPACE_FEED_PATH,
    ...(copies ? { copies } : {}),
    ...(catchUpProject ? { catchUpProject } : {}),
  });
  const machines = environments.filter((environment) =>
    space?.copies.some((copy) => copy.environmentId === environment.environmentId),
  );
  const decisions = useWorkspaceDecisions(space ? [space] : []);
  const inventory = useSpaceInventory(space?.threads ?? []);
  const automations = useSpaceAutomations(copies ?? []);
  const feedFiles = resources.status === "ready" ? resources.data.files : [];
  const files = [...feedFiles, ...inventory.files];

  if (!space && !bootstrapped) return null;

  const title = space?.project.title ?? "Space unavailable";
  const chats = space ? [...(lead ? [lead] : []), ...space.leadChildren, ...space.otherChats] : [];
  const pullRequests = space?.openPullRequests ?? [];
  const openDecisions = decisions.filter((row) => row.card.status === "open").length;
  const counts: Readonly<Record<string, number>> = {
    overview: (space?.waiting.length ?? 0) + openDecisions,
    chats: chats.length,
    prs: pullRequests.length,
    files: files.length,
    automations: automations.reduce((sum, row) => sum + row.tasks.length, 0),
    meetings: resources.status === "ready" ? resources.data.meetings.length : 0,
  };
  const tab = selected.key === key && selected.hash === focusedRequest ? selected.tab : "overview";
  const tabs: ReadonlyArray<readonly [string, string]> = [
    ["overview", "Overview"],
    ["chats", "Chats"],
    ["prs", "PRs"],
    ["files", "Files"],
    ["meetings", "Meetings"],
    ["automations", "Automations"],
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
              {space.pinned && <small>Pinned</small>}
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
                  {pullRequests.length} {pullRequests.length === 1 ? "PR" : "PRs"}
                </small>
              )}
            </p>
          )}
        </header>
        {space && (
          <nav data-space-tabs="" aria-label="Space sections">
            {tabs.map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={tab === id}
                onClick={() => setSelected({ key, hash: focusedRequest, tab: id })}
              >
                {label} <small>{counts[id]}</small>
              </button>
            ))}
          </nav>
        )}
        {tab === "overview" && lead && (
          <LeadCatchUp
            lead={lead}
            catchUp={resources.status === "ready" ? resources.data.catchUp : undefined}
            needsMe={space.waiting.length + openDecisions > 0}
            link={
              <Link to="/$environmentId/$threadId" params={buildThreadRouteParams(lead.ref)}>
                Open lead chat
                <ArrowRightIcon aria-hidden />
              </Link>
            }
          />
        )}
        {tab === "overview" && space && !lead && <p>Pin a thread to set a lead.</p>}
        {tab === "files" && (
          <SpaceFiles resources={resources} files={files} loading={inventory.loading} />
        )}
        {tab === "meetings" && <SpaceMeetings resources={resources} />}
        {tab === "automations" && (
          <SpaceAutomations
            groups={automations}
            machineLabel={(id) => machines.find((machine) => machine.environmentId === id)?.label}
          />
        )}
        {tab === "chats" && chats.length === 0 && <p>No active chats</p>}
        {tab === "prs" && pullRequests.length === 0 && <p>No open pull requests</p>}
        {tab === "overview" && space && (space.waiting.length > 0 || decisions.length > 0) ? (
          <section>
            <SectionHeading count={space.waiting.length + openDecisions}>
              Waiting on you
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
              Chats
              {tab === "overview" ? (
                <button
                  type="button"
                  data-space-view-all=""
                  onClick={() => setSelected({ key, hash: focusedRequest, tab: "chats" })}
                >
                  View all
                </button>
              ) : null}
            </SectionHeading>
            <ThreadRows rows={tab === "overview" ? chats.slice(0, 5) : chats} lead={lead} />
          </section>
        ) : null}
        {(tab === "overview" || tab === "prs") && pullRequests.length > 0 ? (
          <section>
            <SectionHeading count={pullRequests.length}>Open PRs</SectionHeading>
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
                    <small
                      data-tone={
                        link.snapshot?.checksState === "passing"
                          ? "added"
                          : link.snapshot?.checksState === "failing"
                            ? "removed"
                            : undefined
                      }
                    >
                      {link.snapshot?.checksState === "passing"
                        ? "Checks passed"
                        : link.snapshot?.checksState === "failing"
                          ? "Checks failed"
                          : link.snapshot?.checksState === "pending"
                            ? "Checks pending"
                            : "No check status"}
                    </small>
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
  const { canPin, togglePin, openSettings } = useSpaceMenu(space);
  const name = space.project.title;
  const pinLabel = space.pinned ? `Unpin ${name}` : `Pin ${name}`;
  const settingsLabel = "Project settings";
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
