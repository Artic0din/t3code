import { useAtomValue } from "@effect/atom-react";
import { primaryServerKeybindingsAtom } from "../state/server";
import { useClientSettings } from "../hooks/useSettings";
import { useSoftwareKeyboardOpen } from "../hooks/useSoftwareKeyboardOpen";
import { composerSubmissionIntentForKey } from "../composer-logic";
import { splitTransferredFiles } from "../components/chat/workspaceFileDrop";
import {
  clipboardHtmlImageContent,
  clipboardImageNotReady,
  imagesToAttachBesidePastedText,
  shouldHandleComposerAttachmentPaste,
} from "../components/chat/composerAttachmentFiles";
import { ProjectDecision, useWorkspaceDecisions } from "./WorkspaceDecisions";
import { decisionAnchor } from "./decisionQueue";
import { SpaceCatchUp, SpaceFiles, SpaceMeetings, useSpaceResources } from "./spaceResources";
import { SpaceAutomations } from "./SpaceAutomations";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { projectKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedProjectRef } from "@t3tools/contracts";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { T, part, plural, useGT } from "gt-react";
import {
  ActivityIcon,
  ArrowUpIcon,
  ArrowUpRightIcon,
  BookOpenIcon,
  ChartNoAxesColumnIncreasingIcon,
  ChevronDownIcon,
  FolderIcon,
  HouseIcon,
  KeyboardIcon,
  LayoutGridIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SquarePenIcon,
  ZapIcon,
} from "lucide-react";
import { useContext, useRef, useState, type ReactNode } from "react";

import { openCommandPalette } from "../commandPaletteBus";
import { AccountGivenNameContext } from "../cloud/accountGivenName";
import { ProjectFavicon } from "../components/ProjectFavicon";
import { RelativeTime } from "../components/RelativeTime";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { NoProjectsHero } from "../components/NoProjectsHero";
import { sortScopedProjectsForSidebar, useSnoozeWakeClock } from "../components/Sidebar.logic";
import { WorkspacePageContainer } from "../components/WorkspacePageContainer";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";
import { SidebarInset, SidebarTrigger } from "../components/ui/sidebar";
import { isElectron } from "../env";
import { useNowMinute } from "../hooks/useNowMinute";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { observeResize } from "../lib/observeResize";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import {
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useQuietThreadShells,
} from "../state/entities";
import { useEnvironments } from "../state/environments";
import { buildThreadRouteParams } from "../threadRoutes";
import { deriveWorkspace, isWorkspaceProject, type Space } from "./model";
import { RequestQueue, requestAnchor } from "./RequestQueue";
import "./workspaceDashboard.css";

const rowClass =
  "flex min-w-0 items-center gap-3 rounded-md px-2 py-3 text-base outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function useWorkspace() {
  const projects = useProjects();
  const threads = useQuietThreadShells();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const now = useSnoozeWakeClock(threads);
  const workspace = deriveWorkspace(projects, threads, now);
  return { workspace, projects, threads, bootstrapped };
}

const fridayComposerId = "workspace-friday-prompt";

function useWorkspaceDraft(projectRef?: ScopedProjectRef) {
  const projects = useProjects();
  const threads = useQuietThreadShells();
  const handleNewThread = useNewThreadHandler();
  const defaultProject = sortScopedProjectsForSidebar(
    projects.filter(isWorkspaceProject),
    threads,
    "updated_at",
  )[0];
  const destination =
    projectRef ??
    (defaultProject && scopeProjectRef(defaultProject.environmentId, defaultProject.id));
  return {
    destination,
    openDraft: async (prompt?: string, files: File[] = []) => {
      if (!destination) return null;
      const ref = destination;
      const opened = await handleNewThread(ref, prompt ? { prompt } : undefined);
      if (opened && files.length > 0) {
        useSidebarPendingFileDropStore.getState().queuePendingFileDrop({
          threadRef: { environmentId: ref.environmentId, threadId: opened.threadId },
          files,
        });
      }
      return opened;
    },
  };
}

function jumpToRequest(request: Space["waiting"][number]) {
  const card = document.getElementById(requestAnchor(request));
  card?.focus({ preventScroll: true });
  card?.scrollIntoView({ block: "nearest" });
}

function SpaceMark({ project }: { readonly project: Space["project"] }) {
  return <ProjectFavicon project={project} className="size-3.5 shrink-0" defer />;
}

function CompactSpaceLink({
  space,
  showActivity = false,
}: {
  readonly space: Space;
  readonly showActivity?: boolean;
}) {
  const gt = useGT();
  const details = (
    <>
      <SpaceMark project={space.project} />
      <span>{space.project.title}</span>
      {showActivity ? (
        <small>
          {space.workingCount > 0 ? gt`${{ count: space.workingCount }} running` : null}
          {space.workingCount > 0 ? " · " : null}
          <RelativeTime compact timestamp={space.updatedAt} />
        </small>
      ) : null}
    </>
  );
  if (showActivity || !space.lead) {
    return (
      <Link data-home-space-row="" to="/spaces/$environmentId/$projectId" params={space.ref}>
        {details}
        {!showActivity && space.waiting.length > 0 ? (
          <i data-home-attention-dot="" aria-label={gt`Needs me`} />
        ) : null}
      </Link>
    );
  }
  return (
    <div data-home-rail-space="">
      <Link
        data-home-space-row=""
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(space.lead.ref)}
      >
        {details}
      </Link>
      {space.waiting.length > 0 ? <i data-home-attention-dot="" aria-label={gt`Needs me`} /> : null}
      <Link
        data-home-rail-space-overview=""
        to="/spaces/$environmentId/$projectId"
        params={space.ref}
        aria-label={gt`Open ${{ project: space.project.title }} overview`}
      >
        <LayoutGridIcon />
      </Link>
    </div>
  );
}

export function WorkspaceHomeRail() {
  const gt = useGT();
  const { workspace } = useWorkspace();
  const { environments } = useEnvironments();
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

  const decisions = useWorkspaceDecisions(workspace.spaces).filter(
    (row) => row.card.status === "open",
  );
  const recent =
    pathname === "/" || pathname.startsWith("/spaces") || pathname === "/pulse"
      ? []
      : workspace.spaces
          .flatMap((space) => [...space.leadChildren, ...space.otherChats])
          .toSorted((a, b) => b.thread.updatedAt.localeCompare(a.thread.updatedAt))
          .slice(0, 8);

  const groups =
    environments.length > 1
      ? environments.map((environment) => ({
          id: environment.environmentId,
          label: environment.label,
          spaces: workspace.spaces.filter(
            (space) => space.ref.environmentId === environment.environmentId,
          ),
        }))
      : workspace.spaces.some((space) => space.project.pinnedAt != null)
        ? [
            {
              id: "pinned",
              label: gt`Pinned`,
              spaces: workspace.spaces.filter((space) => space.project.pinnedAt != null),
            },
            {
              id: "other",
              label: gt`Other spaces`,
              spaces: workspace.spaces.filter((space) => space.project.pinnedAt == null),
            },
          ]
        : [{ id: "all", label: "", spaces: workspace.spaces }];

  return (
    <div data-workspace-home-rail="">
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
        <Link to="/spaces">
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
      <div data-home-rail-scroll="">
        <details open>
          <summary>
            <ChevronDownIcon />
            <T>Needs me</T> <b>{workspace.waiting.length + decisions.length}</b>
          </summary>
          {workspace.waiting.map((request) => {
            const subtitle = (
              <>
                <i data-home-attention-dot="" aria-hidden="true" />
                <span>
                  <strong>{request.thread.title}</strong>
                  <small>
                    {request.project.title} ·{" "}
                    {request.kind === "approval" ? <T>needs your ok</T> : <T>asked a question</T>} ·{" "}
                    <RelativeTime compact timestamp={request.since} />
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
              <i data-home-attention-dot="" aria-hidden="true" />
              <span>
                <strong>{card.title}</strong>
                <small>{space.project.title}</small>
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
        {recent.length > 0 && (
          <details open>
            <summary>
              <ChevronDownIcon />
              <T>Recents</T>
            </summary>
            {recent.map((row) => (
              <Link
                key={threadKey(row.ref)}
                data-home-recent=""
                to="/$environmentId/$threadId"
                params={buildThreadRouteParams(row.ref)}
              >
                {row.thread.title}
              </Link>
            ))}
          </details>
        )}
      </div>
      <footer data-home-rail-footer="">
        <Link to="/settings">
          <SettingsIcon />
          <T>Settings</T>
        </Link>
        <Link to="/usage" aria-label={gt`Usage`}>
          <ChartNoAxesColumnIncreasingIcon />
        </Link>
        <Link to="/settings/keybindings" aria-label={gt`Keyboard shortcuts`}>
          <KeyboardIcon />
        </Link>
      </footer>
    </div>
  );
}

function AttachmentThumbnail({ file }: { readonly file: File }) {
  if (!file.type.startsWith("image/")) return null;
  return (
    <img
      alt=""
      ref={(node) => {
        if (!node) return;
        const url = URL.createObjectURL(file);
        node.src = url;
        return () => URL.revokeObjectURL(url);
      }}
    />
  );
}

// The composer floats over the page, so the page reserves its current height below the content.
function publishComposerHeight(form: HTMLFormElement | null) {
  const page = form?.parentElement;
  if (!form || !page) return;
  return observeResize(form, () => {
    page.style.setProperty("--home-composer-height", `${form.offsetHeight}px`);
  });
}

function FridayComposer({ projectRef }: { readonly projectRef?: ScopedProjectRef }) {
  const gt = useGT();
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const softwareKeyboardOpen = useSoftwareKeyboardOpen();
  const requestedFocus = useLocation({ select: (location) => location.hash === fridayComposerId });
  const { openDraft } = useWorkspaceDraft(projectRef);
  const [prompt, setPrompt] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [status, setStatus] = useState<"ready" | "opening" | "error" | "clipboard">("ready");
  const opening = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  const addFiles = (incoming: FileList | readonly File[] | null) => {
    if (!incoming?.length || opening.current) return;
    setStatus("ready");
    setFiles((current) => [...current, ...Array.from(incoming)]);
  };
  const placeholder = projectRef ? gt`Start a chat in this space…` : gt`Ask Friday anything…`;

  async function handoff() {
    if (opening.current || (!prompt.trim() && files.length === 0)) return;
    opening.current = true;
    setStatus("opening");
    try {
      const opened = await openDraft(prompt, files);
      setStatus(opened === null ? "error" : "ready");
      if (opened) {
        setPrompt("");
        setFiles([]);
      }
    } catch {
      setStatus("error");
    }
    opening.current = false;
  }

  return (
    <form
      ref={publishComposerHeight}
      data-home-composer=""
      onSubmit={(event) => {
        event.preventDefault();
        void handoff();
      }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        addFiles(splitTransferredFiles(event.dataTransfer).files);
      }}
    >
      <textarea
        id={fridayComposerId}
        ref={(node) => {
          if (requestedFocus) node?.focus({ preventScroll: true });
        }}
        aria-label={placeholder}
        placeholder={placeholder}
        onPaste={(event) => {
          const transfer = event.clipboardData;
          const split = splitTransferredFiles(transfer);
          if (clipboardImageNotReady({ ...split, types: transfer.types })) {
            event.preventDefault();
            setStatus("clipboard");
            return;
          }
          const plainText = transfer.getData("text/plain");
          const html = clipboardHtmlImageContent(transfer.getData("text/html"));
          if (
            shouldHandleComposerAttachmentPaste({
              files: split.files,
              plainText,
              htmlIsOnlyImage: html === "only-image",
            })
          ) {
            event.preventDefault();
            addFiles(split.files);
          } else {
            addFiles(
              imagesToAttachBesidePastedText({
                files: split.files,
                plainText,
                htmlHasImageAndText: html === "image-and-text",
              }),
            );
          }
        }}
        disabled={status === "opening"}
        rows={1}
        value={prompt}
        onChange={(event) => setPrompt(event.target.value)}
        onKeyDown={(event) => {
          if (
            composerSubmissionIntentForKey({
              event: event.nativeEvent,
              keybindings,
              context: {},
              isSoftwareKeyboardOpen: softwareKeyboardOpen,
              isDraftThread: true,
              sendShortcut,
              prompt,
            }) === "foreground"
          ) {
            event.preventDefault();
            void handoff();
          }
        }}
      />
      {files.length > 0 ? (
        <div data-home-composer-files="">
          {files.map((file, index) => (
            <button
              key={JSON.stringify([file.name, file.size, file.lastModified, index])}
              type="button"
              onClick={() => setFiles(files.filter((_, position) => position !== index))}
              aria-label={gt`Remove ${{ name: file.name }}`}
            >
              <AttachmentThumbnail file={file} />
              {file.name} ×
            </button>
          ))}
        </div>
      ) : null}
      {status === "clipboard" && (
        <p data-home-composer-error="" role="alert">
          <T>The pasted image has not finished copying. Paste again in a moment.</T>
        </p>
      )}
      {status === "error" ? (
        <p data-home-composer-error="" role="alert">
          <T>Couldn’t start a new thread</T>
        </p>
      ) : null}
      <div data-home-composer-actions="">
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            addFiles(event.target.files);
            event.target.value = "";
          }}
        />
        <button
          type="button"
          aria-label={gt`Attach files`}
          disabled={status === "opening"}
          onClick={() => picker.current?.click()}
        >
          <PlusIcon />
        </button>
        <button
          type="submit"
          aria-label={projectRef ? gt`Open draft` : gt`Open Friday draft`}
          disabled={status === "opening" || (!prompt.trim() && files.length === 0)}
        >
          <ArrowUpIcon />
        </button>
      </div>
    </form>
  );
}

export function WorkspaceHome() {
  const gt = useGT();
  const name = useContext(AccountGivenNameContext);
  const { workspace, bootstrapped } = useWorkspace();
  const { spaces, waiting, running } = workspace;
  const { environments } = useEnvironments();
  const environmentLabels = new Map(
    environments.map((entry) => [entry.environmentId, entry.label]),
  );
  const hour = new Date(useNowMinute() + "Z").getHours();
  const greeting =
    hour < 12
      ? name
        ? gt`Good morning,`
        : gt`Good morning`
      : hour < 17
        ? name
          ? gt`Good afternoon,`
          : gt`Good afternoon`
        : name
          ? gt`Good evening,`
          : gt`Good evening`;
  const decisions = useWorkspaceDecisions(spaces);
  const openDecisions = decisions.filter((row) => row.card.status === "open");
  const ready = waiting.length + openDecisions.length;
  const homeTitle = gt({ context: "the home screen" })`Home`;

  if (spaces.length === 0) return bootstrapped ? <NoProjectsHero /> : null;

  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, homeTitle)}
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
                  <T>Checked across your spaces.</T>
                  <br />
                  <span>{gt`${plural(
                    { count: ready },
                    {
                      one: part`${{ count: ready }} thing is ready for you.`,
                      other: part`${{ count: ready }} things are ready for you.`,
                    },
                  )}`}</span>
                </p>
              </header>
              {ready > 0 ? (
                <ul data-home-request-index="" aria-label={gt`Needs me`}>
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
                  <h2>
                    <T>Active spaces</T>
                  </h2>
                  <Link to="/spaces">
                    <T>All spaces</T>
                  </Link>
                </header>
                {spaces
                  .filter((space) => !space.quiet)
                  .slice(0, 4)
                  .map((space) => (
                    <CompactSpaceLink key={projectKey(space.ref)} space={space} showActivity />
                  ))}
              </section>
            </div>
            <section data-workspace-home-requests="" aria-label={gt`Needs me`}>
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
                <p data-home-empty-requests="">
                  <T>No pending requests</T>
                </p>
              )}
            </section>
            {running.length > 0 ? (
              <section className="col-span-full">
                <SectionHeading>
                  <T>Running chats</T>
                </SectionHeading>
                <ThreadRows rows={running} environmentLabels={environmentLabels} showProject />
              </section>
            ) : null}
          </div>
        </div>
        <FridayComposer />
      </div>
    </SidebarInset>
  );
}

export function WorkspaceSpaces() {
  const gt = useGT();
  const { workspace } = useWorkspace();
  const { environments } = useEnvironments();
  const labels = new Map(
    environments.map((environment) => [environment.environmentId, environment.label]),
  );
  return (
    <DashboardPage title={gt`Spaces`}>
      <h1 className="text-3xl font-semibold">
        <T>Spaces</T>
      </h1>
      <ul className="divide-y divide-border border-y border-border">
        {workspace.spaces.map((space) => (
          <SpaceRow
            key={projectKey(space.ref)}
            space={space}
            environmentLabel={
              environments.length > 1 ? labels.get(space.ref.environmentId) : undefined
            }
          />
        ))}
      </ul>
    </DashboardPage>
  );
}

export function WorkspaceSpace({ projectRef }: { readonly projectRef: ScopedProjectRef }) {
  const gt = useGT();
  const navigate = useNavigate();
  const [selected, setSelected] = useState({ key: "", hash: "", tab: "overview" });
  const resources = useSpaceResources(projectRef, {
    feedPath: import.meta.env.VITE_WORKSPACE_SPACE_FEED_PATH,
  });
  const { workspace, bootstrapped } = useWorkspace();
  const focusedRequest = useLocation({ select: (location) => location.hash });
  const { environments } = useEnvironments();
  const environmentLabels = new Map(
    environments.map((environment) => [environment.environmentId, environment.label]),
  );
  const key = projectKey(projectRef);
  const space = workspace.spaces.find((candidate) => projectKey(candidate.ref) === key);

  const decisions = useWorkspaceDecisions(space ? [space] : []);

  if (!space && !bootstrapped) return null;

  const title = space?.project.title ?? gt`Space unavailable`;
  const lead = space?.lead;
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
          <h1>
            {space && <SpaceMark project={space.project} />}
            {title}
          </h1>
          {space && (
            <p>
              {environmentLabels.get(space.project.environmentId)}
              {space.openPullRequests.length > 0 && (
                <small>
                  {space.openPullRequests.length} <T>PRs</T>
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
              </button>
            ))}
          </nav>
        )}
        {tab === "overview" &&
          lead &&
          (resources.status === "ready" && resources.data.catchUp ? (
            <SpaceCatchUp
              resources={resources}
              onOpenLead={() => {
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(lead.ref),
                });
              }}
            />
          ) : (
            <section data-space-lead="">
              <div>
                <small>
                  <T>Lead</T>
                </small>
                <p>{lead.thread.title}</p>
              </div>
              <Link to="/$environmentId/$threadId" params={buildThreadRouteParams(lead.ref)}>
                <T>Open lead chat</T>
                <ArrowUpRightIcon />
              </Link>
            </section>
          ))}
        {tab === "overview" && space && !lead && (
          <p>
            <T>Pin a thread to set a lead.</T>
          </p>
        )}
        {tab === "files" && <SpaceFiles resources={resources} />}
        {tab === "meetings" && <SpaceMeetings resources={resources} />}
        {tab === "automations" && <SpaceAutomations project={projectRef} />}
        {tab === "chats" && lead && (
          <ThreadRows rows={[lead]} environmentLabels={environmentLabels} />
        )}
        {tab === "chats" &&
          space &&
          !lead &&
          !space.leadChildren.length &&
          !space.otherChats.length && (
            <p>
              <T>No active chats</T>
            </p>
          )}
        {tab === "prs" && space && !space.openPullRequests.length && (
          <p>
            <T>No open pull requests</T>
          </p>
        )}
        {tab === "overview" && space && (space.waiting.length > 0 || decisions.length > 0) ? (
          <section>
            <SectionHeading>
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
        {(tab === "overview" || tab === "chats") && space && space.leadChildren.length > 0 ? (
          <section>
            <SectionHeading>
              <T>Lead’s threads</T>
            </SectionHeading>
            <ThreadRows rows={space.leadChildren} environmentLabels={environmentLabels} />
          </section>
        ) : null}
        {(tab === "overview" || tab === "chats") && space && space.otherChats.length > 0 ? (
          <section>
            <SectionHeading>
              <T>Other chats</T>
            </SectionHeading>
            <ThreadRows rows={space.otherChats} environmentLabels={environmentLabels} />
          </section>
        ) : null}
        {(tab === "overview" || tab === "prs") && space && space.openPullRequests.length > 0 ? (
          <section>
            <SectionHeading>
              <T>Pull requests</T>
            </SectionHeading>
            <ul className="divide-y divide-border border-y border-border">
              {space.openPullRequests.map(({ project, link }) => (
                <li key={link.url}>
                  <Link
                    to="/pull-requests"
                    search={{
                      state: "open",
                      involvement: "all",
                      repository: link.repository,
                      number: link.number,
                      selectedHost: link.host,
                      selectedProjectId: project.id,
                      selectedEnvironmentId: project.environmentId,
                    }}
                    className={rowClass}
                  >
                    <PullRequestGlyph.pullRequest
                      aria-hidden
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0 flex-1 wrap-anywhere">
                      {link.snapshot?.title ?? link.repository}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {gt`#${{ number: link.number }}`}
                    </span>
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

function DashboardPage({
  title,
  composer,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
  readonly composer?: ReactNode;
}) {
  return (
    <SidebarInset
      {...workspaceAreaProps("space", 1, title)}
      role="main"
      className="relative h-dvh min-h-0 min-w-0 overflow-hidden overscroll-y-none"
    >
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <div
        data-space-scroll=""
        className="@container min-h-0 flex-1 overflow-y-auto text-foreground overscroll-y-contain"
      >
        <WorkspacePageContainer
          width="readable"
          className="gap-8 pt-8 @min-[48rem]:px-10 @min-[48rem]:pt-10"
        >
          {children}
          {composer ? <div data-space-composer-clearance="" aria-hidden /> : null}
        </WorkspacePageContainer>
      </div>
      {composer}
    </SidebarInset>
  );
}

function SectionHeading({ children }: { readonly children: ReactNode }) {
  return <h2 className="mb-3 flex items-baseline gap-2 text-base font-semibold">{children}</h2>;
}

function SpaceRow({
  space,
  environmentLabel,
}: {
  readonly space: Space;
  readonly environmentLabel: string | undefined;
}) {
  const gt = useGT();
  const open = space.openPullRequests.length;
  return (
    <li>
      <Link to="/spaces/$environmentId/$projectId" params={space.ref} className={rowClass}>
        <span className="flex size-9 shrink-0 items-center justify-center self-start rounded-lg border border-border bg-card text-muted-foreground">
          <FolderIcon aria-hidden className="size-4" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium wrap-anywhere">{space.project.title}</span>
            {environmentLabel ? (
              <span className="text-xs text-muted-foreground wrap-anywhere">
                {environmentLabel}
              </span>
            ) : null}
          </span>
          {space.lead ? (
            <span className="text-xs text-muted-foreground wrap-anywhere">
              {gt`Lead: ${{ title: space.lead.thread.title }}`}
            </span>
          ) : null}
          <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>{gt`${{ count: space.workingCount }} working`}</span>
            <span className={space.waiting.length > 0 ? "text-warning-foreground" : undefined}>
              {gt`${{ count: space.waiting.length }} waiting`}
            </span>
            <span>{gt`${plural(
              { count: open },
              {
                one: part`${{ count: open }} open PR`,
                other: part`${{ count: open }} open PRs`,
              },
            )}`}</span>
          </span>
        </span>
        <ArrowUpRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </Link>
    </li>
  );
}

function ThreadRows({
  rows,
  environmentLabels,
  showProject = false,
}: {
  readonly rows: Space["otherChats"];
  readonly environmentLabels: ReadonlyMap<ScopedProjectRef["environmentId"], string>;
  readonly showProject?: boolean;
}) {
  return (
    <ul className="divide-y divide-border border-y border-border">
      {rows.map(({ ref, thread, project }) => (
        <li key={threadKey(ref)}>
          <Link
            to="/$environmentId/$threadId"
            params={buildThreadRouteParams(ref)}
            className={rowClass}
          >
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-muted-foreground" />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="wrap-anywhere">{thread.title}</span>
              {showProject ? (
                <span className="text-xs text-muted-foreground wrap-anywhere">{project.title}</span>
              ) : null}
            </span>
            <span className="max-w-1/3 text-end text-xs text-muted-foreground wrap-anywhere">
              {environmentLabels.get(ref.environmentId)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
