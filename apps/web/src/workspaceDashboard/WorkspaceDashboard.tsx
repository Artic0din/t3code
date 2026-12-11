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
import { ProjectDecision, useHiddenDecisions, useWorkspaceDecisions } from "./WorkspaceDecisions";
import { decisionAnchor } from "./decisionQueue";
import { SpaceCatchUp, SpaceFiles, SpaceMeetings, useSpaceResources } from "./spaceResources";
import { SpaceAutomations } from "./SpaceAutomations";
import { useSpaceMenu } from "./useSpaceMenu";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { projectKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { resolveEnvironmentMachineKind, type ScopedProjectRef } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { T, part, plural, useGT, useLocale } from "gt-react";
import {
  ActivityIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  BookOpenIcon,
  ChevronDownIcon,
  HouseIcon,
  LayoutGridIcon,
  PinIcon,
  PinOffIcon,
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
import { EnvironmentMachineIcon } from "../components/EnvironmentMachineIcon";
import { WorkspacePageContainer } from "../components/WorkspacePageContainer";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";
import { Button } from "../components/ui/button";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { SidebarInset, SidebarTrigger } from "../components/ui/sidebar";
import { isElectron } from "../env";
import { useNowMinute } from "../hooks/useNowMinute";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { observeResize } from "../lib/observeResize";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import {
  useAllEnvironmentShellsBootstrapped,
  useProject,
  useProjects,
  useQuietThreadShells,
} from "../state/entities";
import { useEnvironment, useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { buildThreadRouteParams } from "../threadRoutes";
import {
  deriveWorkspace,
  isWorkspaceProject,
  spaceHolds,
  type Space,
  type WorkspaceThread,
} from "./model";
import { RequestQueue, requestAnchor } from "./RequestQueue";
import { useHiddenRequests } from "./hiddenRequests";
import "@fontsource-variable/newsreader/opsz.css";
import "@fontsource-variable/commissioner";
import "./workspaceDashboard.css";

// English spells small counts out. Other languages inflect the number, so they keep digits.
const smallNumbers = "Zero One Two Three Four Five Six Seven Eight Nine Ten".split(" ");

function useWorkspace() {
  const projects = useProjects();
  const threads = useQuietThreadShells();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const now = useSnoozeWakeClock(threads);
  const { isHidden, showAll } = useHiddenRequests();
  const grouping = useClientSettings(selectProjectGroupingSettings);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const workspace = deriveWorkspace(
    projects,
    threads,
    now,
    isHidden,
    grouping,
    primaryEnvironmentId,
  );
  return { workspace, bootstrapped, showHidden: showAll };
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
  const machine = useEnvironment(space.latestMachine);
  const { menuProps } = useSpaceMenu(space);
  const details = (
    <>
      <SpaceMark project={space.project} />
      <span>{space.project.title}</span>
      {showActivity ? (
        <small>
          {space.workingCount > 0 ? (
            <>
              {gt`${{ count: space.workingCount }} running`}
              {" · "}
            </>
          ) : null}
          <MachineMark machine={machine} />
          <time dateTime={space.updatedAt}>
            <RelativeTime compact timestamp={space.updatedAt} />
          </time>
        </small>
      ) : null}
    </>
  );
  if (showActivity || !space.lead) {
    return (
      <Link
        data-home-space-row=""
        to="/spaces/$environmentId/$projectId"
        params={space.ref}
        {...menuProps}
      >
        {details}
        {!showActivity && space.waiting.length > 0 ? (
          <i data-home-attention-dot="" aria-label={gt`Needs me`} />
        ) : null}
      </Link>
    );
  }
  return (
    <div data-home-rail-space="" {...menuProps}>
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
  const project = useProject(projectRef ?? null);
  const placeholder = project
    ? gt`Ask anything in ${{ space: project.title }}…`
    : gt`Ask Friday anything…`;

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
  const locale = useLocale();
  const name = useContext(AccountGivenNameContext) || import.meta.env.VITE_WORKSPACE_OWNER;
  const { workspace, bootstrapped, showHidden } = useWorkspace();
  const { spaces, waiting, running } = workspace;
  const hiddenDecisions = useHiddenDecisions();
  const hiddenCount = workspace.hiddenCount + hiddenDecisions.count;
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
  const readyCount = gt`${plural(
    { count: ready },
    {
      one: part`${{ count: ready }} thing is ready for you.`,
      other: part`${{ count: ready }} things are ready for you.`,
    },
  )}`;
  const readyText = locale.startsWith("en")
    ? readyCount.replace(/^\d+/, (digits) => smallNumbers[Number(digits)] ?? digits)
    : readyCount;
  const homeTitle = gt({ context: "the home screen" })`Home`;

  if (spaces.length === 0 && waiting.length === 0 && hiddenCount === 0)
    return bootstrapped ? <NoProjectsHero /> : null;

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
                  <T>Checked across your spaces, PRs, and machines.</T>
                  <br />
                  <span>{readyText}</span>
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
              {hiddenCount > 0 ? (
                <button
                  type="button"
                  data-home-show-hidden=""
                  onClick={() => {
                    showHidden();
                    hiddenDecisions.showAll?.();
                  }}
                >
                  {gt`Show hidden (${{ count: hiddenCount }})`}
                </button>
              ) : null}
            </section>
            {running.length > 0 ? (
              <section className="col-span-full">
                <SectionHeading>
                  <T>Running chats</T>
                </SectionHeading>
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

export function WorkspaceSpaces() {
  const gt = useGT();
  const { workspace } = useWorkspace();
  return (
    <DashboardPage title={gt`Spaces`}>
      <div data-spaces="">
        <h1>
          <T>Spaces</T>
        </h1>
        <ul data-space-rows="">
          {workspace.spaces.map((space) => (
            <SpaceRow key={projectKey(space.ref)} space={space} />
          ))}
        </ul>
      </div>
    </DashboardPage>
  );
}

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

function SectionHeading({
  count,
  children,
}: {
  readonly count?: number;
  readonly children: ReactNode;
}) {
  return (
    <h2 data-space-section="">
      {children}
      {count ? <small>{count}</small> : null}
    </h2>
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

function SpaceRow({ space }: { readonly space: Space }) {
  const gt = useGT();
  const machine = useEnvironment(space.latestMachine);
  const { menuProps } = useSpaceMenu(space);
  const open = space.openPullRequests.length;
  return (
    <li {...menuProps}>
      <Link to="/spaces/$environmentId/$projectId" params={space.ref}>
        <span data-home-project-mark="">
          <SpaceMark project={space.project} />
        </span>
        <span>
          <strong>{space.project.title}</strong>
          {space.lead ? <small>{gt`Lead: ${{ title: space.lead.thread.title }}`}</small> : null}
        </span>
        <small>
          {space.waiting.length > 0 ? (
            <span data-space-waiting="">{gt`${{ count: space.waiting.length }} waiting`}</span>
          ) : null}
          {space.workingCount > 0 ? (
            <span>{gt`${{ count: space.workingCount }} working`}</span>
          ) : null}
          {open > 0 ? (
            <span>{gt`${plural(
              { count: open },
              {
                one: part`${{ count: open }} open PR`,
                other: part`${{ count: open }} open PRs`,
              },
            )}`}</span>
          ) : null}
          <MachineMark machine={machine} />
        </small>
      </Link>
    </li>
  );
}

function MachineMark({ machine }: { readonly machine: ReturnType<typeof useEnvironment> }) {
  return machine ? (
    <EnvironmentMachineIcon
      kind={resolveEnvironmentMachineKind(machine.serverConfig)}
      role="img"
      aria-label={machine.label}
    />
  ) : null;
}

/** The opening line of a chat's latest message, without Markdown marks. */
function latestMessage({ thread }: WorkspaceThread) {
  const message = thread.source.latestVisibleMessage;
  const text = message?.text
    .trim()
    .split("\n", 1)[0]
    ?.replace(/^(?:#{1,6}|>|[-*])\s+/, "")
    .replace(/\*\*|`/g, "");
  return message && text
    ? { text, role: message.role, updatedAt: DateTime.formatIso(message.updatedAt) }
    : undefined;
}

function ThreadRows({
  rows,
  lead = null,
  showProject = false,
}: {
  readonly rows: readonly WorkspaceThread[];
  readonly lead?: WorkspaceThread | null | undefined;
  readonly showProject?: boolean;
}) {
  return (
    <ul data-space-rows="">
      {rows.map((row) => (
        <ThreadRow
          key={threadKey(row.ref)}
          row={row}
          isLead={row === lead}
          showProject={showProject}
        />
      ))}
    </ul>
  );
}

function ThreadRow({
  row,
  isLead,
  showProject,
}: {
  readonly row: WorkspaceThread;
  readonly isLead: boolean;
  readonly showProject: boolean;
}) {
  const { ref, thread, project } = row;
  const machine = useEnvironment(ref.environmentId);
  const detail = showProject ? project.title : latestMessage(row)?.text;
  return (
    <li>
      <Link to="/$environmentId/$threadId" params={buildThreadRouteParams(ref)}>
        <i data-space-row-dot={isThreadWorking(thread) ? "working" : ""} aria-hidden />
        <span>
          <strong>
            {thread.title}
            {isLead ? (
              <small data-space-badge="">
                <T>Lead</T>
              </small>
            ) : null}
          </strong>
          {detail ? <small>{detail}</small> : null}
        </span>
        <small>
          <MachineMark machine={machine} />
          <time dateTime={thread.updatedAt}>
            <RelativeTime compact timestamp={thread.updatedAt} />
          </time>
        </small>
      </Link>
    </li>
  );
}
