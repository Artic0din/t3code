/* oxlint-disable t3code/no-untranslated-copy -- Legacy workspace labels are English-only. */
import { useGT } from "gt-react";
import {
  type EnvironmentId,
  type ScopedProjectRef,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
import { type Space, spaceHolds, spaceShows } from "./model";
import { ThreadRows } from "./WorkspaceThreadRows";
import { ProjectDecision, useWorkspaceDecisions } from "./WorkspaceDecisions";

import { decisionAnchor } from "./decisionQueue";
import { LeadCatchUp, SpaceFiles, SpaceMeetings, useSpaceResources } from "./spaceResources";

import { useSpaceInventory } from "./spaceResources/useSpaceInventory";
import { distinctSpaceFiles } from "./spaceResources/spaceInventory";
import { SpaceAutomations, useSpaceAutomations } from "./SpaceAutomations";
import { useSpaceMenu } from "./useSpaceMenu";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { projectKey } from "@t3tools/client-runtime/state/entities";

import { Link, useLocation } from "@tanstack/react-router";

import {
  ArrowUpRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleXIcon,
  PinIcon,
  PinOffIcon,
  SettingsIcon,
} from "lucide-react";

import { useState } from "react";
import { EnvironmentMachineIcon } from "../components/EnvironmentMachineIcon";
import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";
import { Button } from "../components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../components/ui/collapsible";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { useEnvironments } from "../state/environments";
import { buildThreadRouteParams } from "../threadRoutes";

import { groupOf } from "./groupSpaces";
import { RequestQueue } from "./RequestQueue";
import { useSpaceHistory } from "./useSpaceHistory";
import { useWorkspace } from "./useWorkspace";
import { useSpaceGroups } from "./workspaceSync";
import { SpaceMark, SectionHeading } from "./WorkspaceRows";

import { FridayComposer } from "./WorkspaceComposer";
import { DashboardPage } from "./WorkspaceSpaceLayout";

export function WorkspaceSpace({ projectRef }: { readonly projectRef: ScopedProjectRef }) {
  const { environments } = useEnvironments();
  const [selected, setSelected] = useState({ key: "", hash: "", tab: "overview" });
  const gt = useGT();
  const focusedRequest = useLocation({ select: (location) => location.hash });
  const key = projectKey(projectRef);
  const tab = selected.key === key && selected.hash === focusedRequest ? selected.tab : "overview";
  const { workspace, bootstrapped } = useWorkspace();
  const space = workspace.spaces.find((candidate) => spaceHolds(candidate, projectRef));
  const groups = useSpaceGroups();
  const history = useSpaceHistory(space, tab === "files" || tab === "chats" || tab === "prs");
  const lead = space?.lead;
  const copies = space?.copies.map((copy) => {
    const repository = copy.repositoryIdentity?.canonicalKey;
    return {
      ...scopeProjectRef(copy.environmentId, copy.id),
      ...(repository ? { repository } : {}),
    };
  });
  const leadCopy = copies?.find(
    (copy) =>
      copy.environmentId === lead?.ref.environmentId && copy.projectId === lead.thread.projectId,
  );
  const feedPath = import.meta.env.VITE_WORKSPACE_SPACE_FEED_PATH;
  // Read on every tab: the tab counts and the lead's catch-up come from it.
  const resources = useSpaceResources(projectRef, {
    feedPath,
    ...(copies ? { copies } : {}),
    ...(leadCopy ? { lead: leadCopy } : {}),
    enabled: space !== undefined,
  });
  const machines = environments.filter((environment) =>
    space?.copies.some((copy) => copy.environmentId === environment.environmentId),
  );
  const machineLabel = (id: EnvironmentId) =>
    environments.find(({ environmentId }) => environmentId === id)?.label;
  const { decisions } = useWorkspaceDecisions(space ? [space] : []);
  const inventory = useSpaceInventory(space, tab === "files");
  const automations = useSpaceAutomations(copies ?? []);
  const feedFiles = resources.status === "ready" ? resources.data.files : [];
  const files = distinctSpaceFiles([...feedFiles, ...inventory.files]);
  const filesKnown =
    inventory.complete &&
    history.ready &&
    (resources.status === "disconnected" ||
      (resources.status === "ready" && !resources.trouble && !resources.refreshing)) &&
    // The Files panel says "Not connected" then, not that there are none.
    !(
      files.length === 0 &&
      resources.status === "ready" &&
      resources.data.notConnected?.includes("files")
    );
  const machineLabels = (ids: readonly EnvironmentId[]) => [
    ...new Set(ids.map((id) => machineLabel(id) ?? "another machine")),
  ];

  if (!space && !bootstrapped) return null;

  const group = space && groupOf(space, groups);
  const title = space?.project.title ?? "Space unavailable";
  const chats = space ? [...(lead ? [lead] : []), ...space.leadChildren, ...space.otherChats] : [];
  const shownChats =
    tab === "overview"
      ? chats.toSorted((a, b) => b.thread.updatedAt.localeCompare(a.thread.updatedAt)).slice(0, 3)
      : chats;
  const pullRequests = space?.openPullRequests ?? [];
  const openDecisions = decisions.filter((row) => row.card.status === "open").length;
  const counts: Readonly<Record<string, number | undefined>> = {
    overview: (space?.waiting.length ?? 0) + openDecisions,
    chats: history.ready ? chats.length : undefined,
    prs: history.ready ? pullRequests.length : undefined,
    files: filesKnown ? files.length : undefined,
    automations: automations.every((row) => !row.loading && !row.unavailable)
      ? automations.reduce((sum, row) => sum + row.tasks.length, 0)
      : undefined,
    meetings:
      resources.status === "ready" &&
      !resources.trouble &&
      !resources.refreshing &&
      !resources.data.notConnected?.includes("meetings")
        ? resources.data.meetings.length
        : undefined,
  };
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
            <Link
              to="/spaces"
              className="inline-flex items-center gap-1 text-sm text-(--workspace-blue) hover:underline"
            >
              <ChevronLeftIcon aria-hidden className="size-3.5" />
              {gt`Spaces`}
            </Link>
            {space && <SpaceActions space={space} />}
          </div>
          <div data-space-title="">
            <h1>
              {space && <SpaceMark project={space.project} />}
              {title}
            </h1>
            {space && (
              <p data-space-chips="">
                {group && <small>{group.name}</small>}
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
                {history.ready && pullRequests.length > 0 && (
                  <small>
                    {pullRequests.length} {pullRequests.length === 1 ? "PR" : "PRs"}
                  </small>
                )}
              </p>
            )}
          </div>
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
                {label}{" "}
                {counts[id] !== undefined ? (
                  <small className={id === "overview" ? "sr-only" : undefined}>{counts[id]}</small>
                ) : null}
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
                <ArrowUpRightIcon aria-hidden />
              </Link>
            }
          />
        )}
        {tab === "overview" && space && !lead && <p>Pin a thread to set a lead.</p>}
        {tab === "files" && (
          <SpaceFiles
            resources={resources}
            files={files}
            loading={inventory.loading || history.loading}
            partial={inventory.partial}
            offline={machineLabels([...inventory.offline, ...history.offline])}
            unavailable={machineLabels([...inventory.unavailable, ...history.unavailable])}
            retry={() => {
              inventory.retry();
              history.retry();
            }}
          />
        )}
        {tab === "meetings" && <SpaceMeetings resources={resources} />}
        {tab === "automations" && (
          <SpaceAutomations
            groups={automations}
            machineLabel={(id) => machines.find((machine) => machine.environmentId === id)?.label}
          />
        )}
        {(tab === "chats" || tab === "prs") && (
          <>
            {history.loading && <p role="status">Loading older chats…</p>}
            {history.offline.length > 0 && (
              <p role="status">
                {`Older chats are offline on ${machineLabels(history.offline).join(", ")}.`}
              </p>
            )}
            {history.unavailable.length > 0 && (
              <div>
                <p role="status">Older chats are unavailable.</p>
                <Button variant="ghost" size="sm" onClick={history.retry}>
                  Retry older chats
                </Button>
              </div>
            )}
          </>
        )}
        {tab === "chats" && chats.length === 0 && history.ready && <p>No active chats</p>}
        {tab === "prs" && pullRequests.length === 0 && history.ready && (
          <p>No open pull requests</p>
        )}
        {tab === "overview" && space ? (
          <section className="empty:hidden">
            {space.waiting.length > 0 || decisions.length > 0 ? (
              <SectionHeading count={space.waiting.length + openDecisions}>
                Waiting on you
              </SectionHeading>
            ) : null}
            <RequestQueue
              requests={space.waiting}
              focusedRequest={focusedRequest}
              showsReceipt={(outcome) => spaceShows(space, workspace.spaces, outcome)}
            />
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
            <SectionHeading count={history.ready ? chats.length : 0}>
              {tab === "overview" ? gt`Recent chats` : gt`Chats`}
              {tab === "overview" ? (
                <button
                  type="button"
                  data-space-view-all=""
                  onClick={() => setSelected({ key, hash: focusedRequest, tab: "chats" })}
                >
                  {gt`All chats`} <ChevronRightIcon aria-hidden className="size-3.5" />
                </button>
              ) : null}
            </SectionHeading>
            <ThreadRows rows={shownChats} lead={lead} />
          </section>
        ) : null}
        {tab === "chats" && space && space.retiredLeads.length > 0 ? (
          <Collapsible render={<section />}>
            <CollapsibleTrigger className="group flex items-center gap-1 py-1 text-sm text-muted-foreground">
              <ChevronRightIcon aria-hidden className="size-4 group-aria-expanded:rotate-90" />
              Earlier leads {history.ready ? <small>{space.retiredLeads.length}</small> : null}
            </CollapsibleTrigger>
            <CollapsiblePanel>
              <ThreadRows rows={space.retiredLeads} />
            </CollapsiblePanel>
          </Collapsible>
        ) : null}
        {(tab === "overview" || tab === "prs") && pullRequests.length > 0 ? (
          <section>
            <SectionHeading count={history.ready ? pullRequests.length : 0}>
              Open PRs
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
                    <small
                      data-tone={
                        link.snapshot?.checksState === "passing"
                          ? "added"
                          : link.snapshot?.checksState === "failing"
                            ? "removed"
                            : undefined
                      }
                    >
                      {link.snapshot?.checksState === "passing" ? (
                        <CircleCheckIcon role="img" aria-label="Checks passed" />
                      ) : link.snapshot?.checksState === "failing" ? (
                        <CircleXIcon role="img" aria-label="Checks failed" />
                      ) : link.snapshot?.checksState === "pending" ? (
                        "Checks pending"
                      ) : (
                        "No check status"
                      )}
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
