/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import {
  ActivityIcon,
  BookOpenIcon,
  ChartColumnIcon,
  CheckIcon,
  ChevronDownIcon,
  HouseIcon,
  KeyboardIcon,
  LayoutGridIcon,
  PanelsTopLeftIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SquarePenIcon,
  ZapIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";

import { openCommandPalette } from "../commandPaletteBus";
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
import { useComposerDraftStore } from "../composerDraftStore";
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
import { shortcutLabelForCommand, threadJumpCommandForIndex } from "../keybindings";
import { useQuietThreadShells } from "../state/entities";
import { primaryServerKeybindingsAtom } from "../state/server";
import { buildThreadRouteParams } from "../threadRoutes";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { CompactTime } from "./CompactTime";
import { decisionAnchor } from "./decisionQueue";
import { filterSpaces, groupSpaces } from "./groupSpaces";
import { ListMenu, STATUSES } from "./ListMenu";
import { spaceShows, type Space } from "./model";
import { requestAnchor } from "./RequestQueue";
import { draftTitle, SidebarRecents, type RecentRow } from "./SidebarRecents";
import { arrangeRecents, isFiltering } from "./sidebarLists";
import { GroupSync, SidebarSpaces, type Naming } from "./SidebarSpaces";
import { ThreadMenuProvider, useThreadMenu } from "./ThreadMenu";
import { useNeedsMe, type NeedsMeRequest } from "./useNeedsMe";
import { draftRowKey, useOpenThread } from "./useOpenThread";
import { useRecents } from "./useRecents";
import { useThreadSelection } from "./useThreadSelection";
import { useThreadShortcuts, type SidebarRow } from "./useThreadShortcuts";
import { useWorkspace } from "./useWorkspace";
import { fridayComposerId, useWorkspaceDraft } from "./useWorkspaceDraft";
import {
  listPrefs,
  useCanMoveSpaces,
  useFriday,
  useListPrefs,
  useSpaceGroups,
  useWorkspaceSync,
} from "./workspaceSync";

const NO_TITLES: readonly string[] = [];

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
  async function start() {
    if (opening) return;
    setOpening(true);
    setError(false);
    try {
      if (!(await openDraft())) setError(true);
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
          <span>
            <PanelsTopLeftIcon aria-hidden="true" />
          </span>
          <b>Workspace</b>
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
        <Link to="/skills">
          <BookOpenIcon />
          Skills
        </Link>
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
  const needsMe = useNeedsMe(workspace);
  const { requests } = needsMe.listed;
  const open = useOpenThread(useQuietThreadShells());
  const recents = useRecents(workspace.spaces, requests, open.rowKey);
  const { sorts, filters } = useListPrefs();
  const canMoveSpaces = useCanMoveSpaces();
  const { draftIds } = useSidebarDrafts(null, open.draftId, useDraftTerminalLabels());
  // Only a name sort or a text filter reads draft titles, so only then does typing in a draft
  // repaint the sidebar.
  const readsTitles = sorts.recents === "name" || !!filters.recents.text.trim();
  const draftTitles = useComposerDraftStore(
    useShallow((store) =>
      readsTitles
        ? draftIds.map((id) => draftTitle(store.draftsByThreadKey[id]?.prompt ?? ""))
        : NO_TITLES,
    ),
  );
  const groups = filterSpaces(
    groupSpaces(workspace.spaces, useSpaceGroups(), sorts),
    filters.spaces,
    needsMe.attention,
  );
  const [naming, setNaming] = useState<Naming | null>(null);

  const threadRow = (thread: RecentRow["thread"] & {}) => {
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    return { key: threadKey(ref), title: thread.title, thread, ref, draftId: null };
  };
  const recentList = arrangeRecents<RecentRow>(
    {
      drafts: draftIds.map((draftId, index) => ({
        key: draftRowKey(draftId),
        title: draftTitles[index] ?? "",
        thread: null,
        ref: null,
        draftId,
      })),
      threads: recents.threads.map(threadRow),
      waiting: requests.map(({ thread }) => threadRow(thread)),
    },
    sorts.recents,
    filters.recents,
  );
  const recentRows: SidebarRow[] = recentList.map(({ key, ref, draftId }) =>
    ref ? { key, ref } : { key, draftId: draftId! },
  );
  const rows = new Map<string, SidebarRow>();
  for (const { ref } of [
    ...requests,
    ...groups.flatMap(({ spaces }) => spaces.flatMap((space) => space.lead ?? [])),
  ])
    rows.set(threadKey(ref), { key: threadKey(ref), ref });
  for (const row of recentRows) rows.set(row.key, row);
  const shortcuts = useThreadShortcuts([...rows.values()], recentRows, open);
  const selection = useThreadSelection(open.rowKey, shortcuts);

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
        <NeedsMe spaces={workspace.spaces} needsMe={needsMe} />
        <RailSection
          title="Spaces"
          action={
            <>
              <GroupSync />
              <ListMenu
                list="Spaces"
                filter={filters.spaces}
                onFilter={(filter) => listPrefs.filter("spaces", filter)}
                statuses={STATUSES}
                sorts={[
                  { list: "spaces", label: "Spaces" },
                  { list: "groups", label: "Groups" },
                ]}
              />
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
          <SidebarSpaces
            attention={needsMe.attention}
            groups={groups}
            canOrderSpaces={
              canMoveSpaces && sorts.spaces === "manual" && !isFiltering(filters.spaces)
            }
            canOrderGroups={sorts.groups === "manual" && !isFiltering(filters.spaces)}
            naming={naming}
            setNaming={setNaming}
          />
        </RailSection>
        <RailSection
          title="Recents"
          action={
            <ListMenu
              list="Recents"
              filter={filters.recents}
              onFilter={(filter) => listPrefs.filter("recents", filter)}
              statuses={STATUSES}
              sorts={[{ list: "recents", label: "Sort" }]}
            />
          }
        >
          <SidebarRecents
            rows={recentList}
            openKey={open.rowKey}
            jumpLabels={jumpLabels}
            revealRow={useActiveRowReveal(routeReveal, open.rowKey, open.sentInPlace)}
          />
          {recents.hasMore ? (
            <button
              type="button"
              data-home-rail-more=""
              aria-disabled={recents.isLoading}
              onClick={recents.showMore}
            >
              {recents.isLoading
                ? "Loading"
                : recents.hasFailed
                  ? "Could not load older threads. Retry"
                  : "Show more"}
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

function NeedsMe({
  spaces,
  needsMe: { listed, count, complete },
}: {
  readonly spaces: readonly Space[];
  readonly needsMe: ReturnType<typeof useNeedsMe>;
}) {
  return (
    <RailSection title="Needs me" count={count}>
      {listed.requests.length + listed.decisions.length === 0 && complete ? (
        <p data-home-rail-caught-up="">All caught up</p>
      ) : null}
      {listed.requests.map((request) => (
        <RequestLink
          key={requestAnchor(request)}
          request={request}
          space={spaces.find((space) =>
            spaceShows(space, spaces, {
              ref: request.ref,
              project: scopeProjectRef(request.project.environmentId, request.project.id),
            }),
          )}
        />
      ))}
      {listed.decisions.map(({ card, space }) => (
        <Link
          key={card.key}
          data-home-rail-request=""
          to="/spaces/$environmentId/$projectId"
          params={space.ref}
          hash={decisionAnchor(card)}
        >
          {card.status === "open" ? (
            <i data-home-attention-dot="" aria-hidden="true" />
          ) : (
            <CheckIcon aria-hidden />
          )}
          <span>
            <strong>{card.title}</strong>
            <small>
              {space.project.title}
              {card.status === "sent"
                ? " · Handed off"
                : card.candidate.summary
                  ? ` · ${card.candidate.summary}`
                  : null}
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
  readonly request: NeedsMeRequest;
  readonly space: Space | undefined;
}) {
  const { rowProps } = useThreadMenu(request.ref);
  const label = (
    <>
      {request.handedOff ? (
        <CheckIcon aria-hidden />
      ) : (
        <i data-home-attention-dot="" aria-hidden="true" />
      )}
      <span>
        <strong>{request.thread.title}</strong>
        <small>
          {request.project.title} ·{" "}
          {request.handedOff ? (
            "Handed off"
          ) : (
            <>
              {request.kind === "approval" ? "needs your ok" : "asked a question"} ·{" "}
              <CompactTime timestamp={request.since} />
            </>
          )}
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
  function open(to: "/settings" | "/settings/keybindings" | "/usage") {
    setOpenMobile(false);
    void navigate({ to });
  }
  return (
    <SidebarFooter>
      <div className="-mb-1 flex flex-col gap-2 empty:hidden">
        <SidebarHostPressureWarning />
        <SidebarProviderUpdatePill />
        <SidebarUpdateArchitectureWarning />
      </div>
      <div data-home-rail-footer-menu="">
        <SidebarMenu className="flex-row items-center">
          <SidebarMenuItem className="min-w-0 flex-1">
            <SidebarMenuButton size="sm" onClick={() => open("/settings")}>
              <SettingsIcon />
              <span>Settings</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <FooterShortcut label="Usage" onClick={() => open("/usage")}>
            <ChartColumnIcon />
          </FooterShortcut>
          <FooterShortcut label="Keyboard shortcuts" onClick={() => open("/settings/keybindings")}>
            <KeyboardIcon />
          </FooterShortcut>
          <SidebarThreadUndoNotice />
          <SidebarUpdatePill />
        </SidebarMenu>
      </div>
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
