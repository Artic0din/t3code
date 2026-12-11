/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import {
  ActivityIcon,
  BookOpenIcon,
  ChartNoAxesColumnIcon,
  ChevronDownIcon,
  HouseIcon,
  KeyboardIcon,
  LayoutGridIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SquarePenIcon,
  ZapIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { openCommandPalette } from "../commandPaletteBus";
import { readIssueListPreferences } from "../components/issue/issueListPreferences";
import { IssueGlyph } from "../components/issue/issuePresentation";
import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";
import { readPullRequestListPreferences } from "../components/pullRequest/pullRequestListPreferences";
import { useThreadJumpHintsVisible } from "../components/Sidebar.logic";
import { useDraftTerminalLabels, useSidebarDrafts } from "../components/sidebar/SidebarDraftBlock";
import { SidebarFolderDrop } from "../components/sidebar/SidebarFolderDrop";
import { SidebarHostPressureWarning } from "../components/sidebar/SidebarHostPressureWarning";
import { SidebarProviderUpdatePill } from "../components/sidebar/SidebarProviderUpdatePill";
import { SidebarThreadUndoNotice } from "../components/sidebar/SidebarThreadUndoNotice";
import {
  SidebarUpdateArchitectureWarning,
  SidebarUpdatePill,
} from "../components/sidebar/SidebarUpdatePill";
import { useActiveRowReveal, type SidebarRouteReveal } from "../components/sidebar/routeReveal";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import {
  SidebarContent,
  SidebarFooter,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebar,
} from "../components/ui/sidebar";
import { useHiddenNavigationEntries } from "../hooks/useHiddenNavigationEntries";
import { shortcutLabelForCommand, threadJumpCommandForIndex } from "../keybindings";
import { useQuietThreadShells } from "../state/entities";
import { useIssuesSupported, usePullRequestsSupported } from "../state/environments";
import { primaryServerKeybindingsAtom } from "../state/server";
import { buildThreadRouteParams } from "../threadRoutes";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { CompactTime } from "./CompactTime";
import { decisionAnchor } from "./decisionQueue";
import { everyChatListKnownAtom } from "./everyChatListKnown";
import { groupSpaces } from "./groupSpaces";
import type { Space, Workspace } from "./model";
import { requestAnchor } from "./RequestQueue";
import { SidebarRecents } from "./SidebarRecents";
import { GroupSync, SidebarSpaces, type Naming } from "./SidebarSpaces";
import { ThreadMenuProvider, useThreadMenu } from "./ThreadMenu";
import { draftRowKey, useOpenThread } from "./useOpenThread";
import { useRecents } from "./useRecents";
import { useThreadSelection } from "./useThreadSelection";
import { useThreadShortcuts, type SidebarRow } from "./useThreadShortcuts";
import { useWorkspace } from "./useWorkspace";
import { fridayComposerId, useWorkspaceDraft } from "./useWorkspaceDraft";
import { useWorkspaceDecisions } from "./WorkspaceDecisions";
import { useFriday, useSpaceGroups, useWorkspaceSync } from "./workspaceSync";

/** The dashboard's own sidebar, in place of T3's thread list. */
export function WorkspaceSidebar({ routeReveal }: { readonly routeReveal: SidebarRouteReveal }) {
  const { isMobile, setOpenMobile } = useSidebar();
  useWorkspaceSync();
  return (
    <div
      data-workspace-home-rail=""
      onClick={({ currentTarget, target }) => {
        if (!(target instanceof Element) || !currentTarget.contains(target)) return;
        if (target.closest("a")) useThreadSelectionStore.getState().clearSelection();
        if (
          isMobile &&
          target.closest("a, :is([data-home-rail-quick], [data-home-rail-nav]) button")
        )
          setOpenMobile(false);
      }}
    >
      <SidebarFolderDrop>
        <RailHeader />
        <RailSections routeReveal={routeReveal} />
        <RailFooter />
      </SidebarFolderDrop>
    </div>
  );
}

function RailHeader() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigate = useNavigate();
  const friday = useFriday();
  const { setOpenMobile } = useSidebar();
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

  function askFriday() {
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
        <SidebarTrigger aria-label="Toggle main sidebar" data-home-rail-icon="" />
        <button
          type="button"
          data-home-rail-icon=""
          aria-label="Search"
          onClick={() => {
            setOpenMobile(false);
            openCommandPalette();
          }}
        >
          <SearchIcon />
        </button>
      </header>
      <div data-home-rail-quick="">
        {friday ? (
          <Link to="/$environmentId/$threadId" params={buildThreadRouteParams(friday)}>
            <ZapIcon />
            Friday
          </Link>
        ) : (
          <button type="button" disabled={!destination} onClick={askFriday}>
            <ZapIcon />
            Friday
          </button>
        )}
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

function RailSections({ routeReveal }: { readonly routeReveal: SidebarRouteReveal }) {
  const { workspace } = useWorkspace();
  const open = useOpenThread(useQuietThreadShells());
  const recents = useRecents(workspace, open.rowKey);
  const { draftIds } = useSidebarDrafts(null, open.draftId, useDraftTerminalLabels());
  const groups = groupSpaces(workspace.spaces, useSpaceGroups());
  const [naming, setNaming] = useState<Naming | null>(null);

  const recentRefs = recents.threads.map(({ environmentId, id }) =>
    scopeThreadRef(environmentId, id),
  );
  const recentRows: SidebarRow[] = [
    ...draftIds.map((draftId) => ({ key: draftRowKey(draftId), draftId })),
    ...recentRefs.map((ref) => ({ key: threadKey(ref), ref })),
  ];
  const rows = new Map<string, SidebarRow>();
  for (const { ref } of [
    ...workspace.waiting,
    ...groups.flatMap(({ spaces }) => spaces.flatMap((space) => space.lead ?? [])),
  ])
    rows.set(threadKey(ref), { key: threadKey(ref), ref });
  for (const row of recentRows) rows.set(row.key, row);
  const shortcuts = useThreadShortcuts([...rows.values()], recentRows, open);
  const chats = [...workspace.waiting.map(({ ref }) => ref), ...recentRefs];
  const selection = useThreadSelection(
    new Map(chats.map((ref) => [threadKey(ref), ref])),
    open.rowKey,
    shortcuts,
  );

  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const jumpLabels = new Map<string, string>();
  if (useThreadJumpHintsVisible(keybindings, open.ref)) {
    for (const [index, row] of recentRows.entries()) {
      const command = threadJumpCommandForIndex(index);
      if (!command) break;
      const label = shortcutLabelForCommand(keybindings, command);
      if (label) jumpLabels.set(row.key, label);
    }
  }

  return (
    <SidebarContent data-home-rail-sections="">
      <ThreadMenuProvider selection={selection}>
        <NeedsMe workspace={workspace} />
        <RailSection
          title="Spaces"
          action={
            <>
              <GroupSync />
              <button
                type="button"
                data-home-rail-icon=""
                aria-label="New group"
                onClick={() => setNaming({ create: null })}
              >
                <PlusIcon />
              </button>
            </>
          }
        >
          <SidebarSpaces groups={groups} naming={naming} setNaming={setNaming} />
        </RailSection>
        <RailSection title="Recents">
          <SidebarRecents
            threads={recents.threads}
            draftIds={draftIds}
            openKey={open.rowKey}
            jumpLabels={jumpLabels}
            revealRow={useActiveRowReveal(routeReveal, open.rowKey, open.sentInPlace)}
          />
          {recents.hasMore ? (
            <button type="button" data-home-rail-more="" onClick={recents.showMore}>
              Show more
            </button>
          ) : null}
          {recents.showLess ? (
            <button type="button" data-home-rail-more="" onClick={recents.showLess}>
              Show less
            </button>
          ) : null}
        </RailSection>
      </ThreadMenuProvider>
    </SidebarContent>
  );
}

function RailSection({
  title,
  count = 0,
  action,
  children,
}: {
  readonly title: string;
  readonly count?: number;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div data-home-rail-section="">
      <details open>
        <summary>
          <ChevronDownIcon />
          {title} {count > 0 ? <b>{count}</b> : null}
        </summary>
        {children}
      </details>
      {action ? <div data-home-rail-action="">{action}</div> : null}
    </div>
  );
}

function NeedsMe({ workspace }: { readonly workspace: Workspace }) {
  const everyListKnown = useAtomValue(everyChatListKnownAtom);
  const decisions = useWorkspaceDecisions(workspace.spaces);
  const count =
    workspace.waiting.length + decisions.filter((row) => row.card.status === "open").length;
  return (
    <RailSection title="Needs me" count={count}>
      {count === 0 && everyListKnown ? <p data-home-rail-caught-up="">All caught up</p> : null}
      {workspace.waiting.map((request) => (
        <RequestLink
          key={requestAnchor(request)}
          request={request}
          space={workspace.spaces.find((space) => space.waiting.includes(request))}
        />
      ))}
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
    </RailSection>
  );
}

function RequestLink({
  request,
  space,
}: {
  readonly request: Workspace["waiting"][number];
  readonly space: Space | undefined;
}) {
  const { rowProps } = useThreadMenu(request.ref);
  const label = (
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
  // A question is answered in its chat. A decision has a card on its Space's page.
  return request.kind === "question" || !space ? (
    <Link
      data-home-rail-request=""
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(request.ref)}
      {...rowProps}
    >
      {label}
    </Link>
  ) : (
    <Link
      data-home-rail-request=""
      to="/spaces/$environmentId/$projectId"
      params={space.ref}
      hash={requestAnchor(request)}
      {...rowProps}
    >
      {label}
    </Link>
  );
}

function RailFooter() {
  const navigate = useNavigate();
  const { setOpenMobile } = useSidebar();
  const [hidden] = useHiddenNavigationEntries();
  const showPullRequests = usePullRequestsSupported() && !hidden.includes("pullRequests");
  const showIssues = useIssuesSupported() && !hidden.includes("issues");
  const open: typeof navigate = (options) => {
    setOpenMobile(false);
    return navigate(options);
  };
  return (
    <SidebarFooter>
      <div className="-mb-1 flex flex-col gap-2 empty:hidden">
        <SidebarHostPressureWarning />
        <SidebarProviderUpdatePill />
        <SidebarUpdateArchitectureWarning />
      </div>
      <SidebarMenu className="flex-row items-center">
        <SidebarMenuItem className="min-w-0 flex-1">
          <SidebarMenuButton onClick={() => void open({ to: "/settings" })}>
            <SettingsIcon />
            <span>Settings</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        {showPullRequests ? (
          <FooterShortcut
            label="Pull requests"
            onClick={() =>
              void open({ to: "/pull-requests", search: readPullRequestListPreferences() })
            }
          >
            <PullRequestGlyph.pullRequest />
          </FooterShortcut>
        ) : null}
        {showIssues ? (
          <FooterShortcut
            label="Issues"
            onClick={() => void open({ to: "/issues", search: readIssueListPreferences() })}
          >
            <IssueGlyph.issue />
          </FooterShortcut>
        ) : null}
        <FooterShortcut label="Usage" onClick={() => void open({ to: "/usage" })}>
          <ChartNoAxesColumnIcon />
        </FooterShortcut>
        <FooterShortcut
          label="Keyboard shortcuts"
          onClick={() => void open({ to: "/settings/keybindings" })}
        >
          <KeyboardIcon />
        </FooterShortcut>
        <SidebarThreadUndoNotice />
        <SidebarUpdatePill />
      </SidebarMenu>
    </SidebarFooter>
  );
}

function FooterShortcut({
  label,
  onClick,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton aria-label={label} onClick={onClick} size="icon">
            {children}
          </SidebarMenuButton>
        }
        label={label}
      />
    </SidebarMenuItem>
  );
}
