import { createMemoryHistory } from "@tanstack/react-router";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  AgentToolsListError,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2GetShellSnapshotError,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  WS_METHODS,
  type AgentToolsList,
  type AgentToolsListInput,
  type AgentToolsSkill,
  type OrchestrationV2Command,
  type OrchestrationV2GetOlderSettledThreadsInput,
  type OrchestrationV2ShellStreamItem,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { installChatRouteCommands } from "~/shortcuts/chatRouteCommands";
import { environmentThreadDetails } from "~/state/threads";
import { useThreadSelectionStore } from "~/threadSelectionStore";

import {
  answerRpc,
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  rejectPendingCommand,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";
import { fixtureTime, project, shell, summary } from "./fixtures.test-support";
import type { SpaceGroup } from "./spaceGroups";
import { spaceGroups } from "./workspaceSync";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The app root must connect to the in-memory driver before the router loads.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const atlas = project("atlas", ENVIRONMENT_ID, "Atlas");
const borealis = project("borealis", ENVIRONMENT_ID, "Borealis");
const cobalt = { ...project("cobalt", ENVIRONMENT_ID, "Cobalt"), pinnedAt: fixtureTime };
const day = (date: string) => DateTime.makeUnsafe(`2026-01-${date}T00:00:00.000Z`);
const pinned = { pinnedAt: day("02"), createdAt: day("01") };

// One connection outlives every test in this file, so what it serves does too.
const server = {
  sequence: 1_000,
  threads: [] as readonly EnvironmentThreadShell[],
  projects: [atlas, borealis] as readonly (typeof atlas)[],
  /** Settled threads it counts but leaves out. */
  older: 0,
  queue: null as Queue.Queue<OrchestrationV2ShellStreamItem> | null,
};
const snapshot = (): OrchestrationV2ShellStreamItem => ({
  kind: "snapshot",
  snapshot: {
    schemaVersion: 1,
    snapshotSequence: server.sequence,
    projects: server.projects,
    threads: server.threads.map((thread) => thread.source),
    archivedThreads: [],
    ...(server.older > 0 && {
      olderSettled: {
        before: "2026-01-02T00:00:00.000Z",
        asOfSequence: server.sequence,
        counts: [{ projectId: atlas.id, count: server.older }],
      },
    }),
  },
});
answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () =>
  Stream.unwrap(
    Effect.gen(function* () {
      server.queue = yield* Queue.unbounded<OrchestrationV2ShellStreamItem>();
      yield* Queue.offerAll(server.queue, [snapshot(), { kind: "synchronized" }]);
      return Stream.fromQueue(server.queue);
    }),
  ),
);
async function serve(
  threads: readonly EnvironmentThreadShell[],
  older = 0,
  projects: readonly (typeof atlas)[] = [atlas, borealis],
) {
  server.threads = threads;
  server.projects = projects;
  server.older = older;
  server.sequence += 1;
  const { queue } = server;
  if (queue)
    await act(() => {
      Queue.offerAllUnsafe(queue, [snapshot(), { kind: "synchronized" }]);
    });
}

async function openApp({
  threads = [],
  path = "/",
  friday,
  width = 1280,
  hold = () => false,
  groups = { version: 1, revision: 0, groups: [] },
  decisions = [],
  settings = {},
  projects,
  feed = true,
  providers,
}: {
  readonly threads?: readonly EnvironmentThreadShell[];
  readonly path?: string;
  readonly friday?: { readonly environmentId: string; readonly threadId: string };
  readonly width?: number;
  readonly hold?: (command: OrchestrationV2Command) => boolean;
  readonly groups?: { version: 1; revision: number; groups: readonly SpaceGroup[] };
  readonly decisions?: readonly Record<string, unknown>[];
  readonly settings?: Partial<typeof DEFAULT_CLIENT_SETTINGS>;
  readonly projects?: readonly (typeof atlas)[];
  /** False: this app has no groups feed, as by default. */
  readonly feed?: boolean;
  readonly providers?: ReadonlyArray<unknown>;
}) {
  const before = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, 800);
  localStorage.clear();
  spaceGroups.reload();
  useThreadSelectionStore.getState().clearSelection();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    confirmThreadArchive: false,
    confirmThreadDelete: false,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    ...settings,
  });
  await serve(threads, 0, projects);
  const environment = installFakeEnvironment([], {
    acceptCommands: true,
    holdCommand: hold,
    ...(providers && { providers }),
  });
  const feeds = {
    groups,
    fault: (feed ? null : 404) as null | "offline" | "read-only" | 403 | 404,
  };
  const otherFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : String(input),
      location.href,
    );
    if (pathname === "/v1/friday")
      return friday ? Response.json(friday) : new Response(null, { status: 404 });
    if (pathname === "/v1/decisions/reserve")
      return Response.json({ version: 1, requestId: JSON.parse(String(init?.body)).requestId });
    if (pathname === "/v1/decisions") return Response.json({ version: 1, candidates: decisions });
    if (pathname !== "/v1/space-groups") return otherFetch(input, init);
    if (feeds.fault === "offline") throw new TypeError("offline");
    if (feeds.fault && feeds.fault !== "read-only")
      return new Response(null, { status: feeds.fault });
    if (init?.method !== "POST") return Response.json(feeds.groups);
    if (feeds.fault) return new Response(null, { status: 403 });
    const sent = JSON.parse(String(init.body)) as typeof groups;
    if (sent.revision !== feeds.groups.revision)
      return Response.json({ current: feeds.groups }, { status: 409 });
    feeds.groups = { ...sent, revision: sent.revision + 1 };
    return Response.json(feeds.groups);
  };
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  // AppRoot brings its own router.
  const screen = await render(<AppRoot router={router} />, { router: false });
  const sidebar = page.getByRole("navigation", { name: "Threads" });
  const section = (title: string) =>
    sidebar.getByRole("group").filter({ hasText: new RegExp(`^${title}`) });
  return {
    screen,
    router,
    feeds,
    sidebar,
    section,
    path: () => router.history.location.pathname,
    hrefs: (title: string) =>
      section(title)
        .getByRole("link")
        .elements()
        .map((link) => link.getAttribute("href")),
    recents: () =>
      section("Recents")
        .getByRole("link")
        .elements()
        .map((link) => (link as HTMLElement).innerText),
    selected: () =>
      [...sidebar.element().querySelectorAll<HTMLElement>("[data-selected]")].map(
        (link) => link.innerText,
      ),
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      globalThis.fetch = otherFetch;
      environment[Symbol.dispose]();
      await page.viewport(before.width, before.height);
    },
  };
}
const threadPath = (thread: string) => `/${ENVIRONMENT_ID}/${encodeURIComponent(thread)}`;

// A command left unanswered outlives its test, so each test that sends one has its own chat.
const chat = (
  title: string,
  id: string,
  overrides: Partial<EnvironmentThreadShell["source"]> = {},
) => shell(title, atlas, { ...overrides, id: ThreadId.make(id) });
const atlasLead = chat("Atlas lead", "atlas-lead", pinned);
const oldLead = shell("Borealis lead", borealis, {
  id: ThreadId.make("old-lead"),
  createdAt: day("01"),
});
const newLead = shell("Borealis lead", borealis, {
  id: ThreadId.make("new-lead"),
  createdAt: day("03"),
});
const plain = chat("Plain chat", "plain");
const approval = chat("Ship it", "approval", {
  pendingRuntimeRequest: summary("ok", "command"),
});
const question = shell("Pick a colour", borealis, {
  id: ThreadId.make("question"),
  pendingRuntimeRequest: summary("ask", "user_input"),
});

it("lists each chat once: what needs me, then Spaces, then plain titles", async () => {
  await using app = await openApp({
    threads: [atlasLead, oldLead, newLead, plain, approval, question],
  });
  await expect.element(app.section("Recents").getByRole("link")).toBeVisible();
  expect(app.recents()).toEqual(["Plain chat"]);
  await expect.element(app.section("Needs me").getByText("2", { exact: true })).toBeVisible();
  const needsMe = app.section("Needs me").getByRole("link");
  expect(needsMe.elements().map((link) => link.textContent)).toEqual([
    expect.stringMatching(/Ship it.*Atlas · needs your ok · .*ago/),
    expect.stringMatching(/Pick a colour.*Borealis · asked a question · .*ago/),
  ]);
  expect(app.hrefs("Needs me")).toEqual([
    expect.stringMatching(new RegExp(`^/spaces/${ENVIRONMENT_ID}/atlas#request-`)),
    threadPath(question.id),
  ]);
  expect(app.hrefs("Spaces").toSorted()).toEqual(
    [
      threadPath(atlasLead.id),
      `/spaces/${ENVIRONMENT_ID}/atlas`,
      threadPath(newLead.id),
      `/spaces/${ENVIRONMENT_ID}/borealis`,
    ].toSorted(),
  );
  await expect.element(app.sidebar.getByRole("combobox")).not.toBeInTheDocument();
  const footer = app.sidebar.element().querySelector('[data-sidebar="footer"]')!;
  expect(
    [...footer.querySelectorAll("button")].map(
      (button) => button.getAttribute("aria-label") ?? button.textContent,
    ),
  ).toEqual(["Settings", "Usage", "Keyboard shortcuts"]);
});

it("opens a question in its chat with an empty message box, and a decision on its Space's card", async () => {
  await using app = await openApp({ threads: [approval, question] });
  await app
    .section("Needs me")
    .getByRole("link", { name: /Pick a colour/ })
    .click();
  expect(app.path()).toBe(threadPath(question.id));
  await app
    .section("Needs me")
    .getByRole("link", { name: /Ship it/ })
    .click();
  expect(app.path()).toBe(`/spaces/${ENVIRONMENT_ID}/atlas`);
  await vi.waitFor(() => {
    expect(document.activeElement?.id).toMatch(/^request-/);
    expect(document.activeElement?.textContent).toContain("Ship it");
  });
});

it("opens a Space's lead from its row and its overview from the icon that replaces the dot", async () => {
  await using app = await openApp({
    threads: [atlasLead, approval],
  });
  const spaces = app.section("Spaces");
  const overview = spaces.getByRole("link", { name: "Open Atlas overview" });
  const dot = spaces.getByRole("img", { name: "Needs me" });
  await app.sidebar.getByText("Recents").hover();
  await expect.element(overview).toHaveStyle({ opacity: "0" });
  await expect.element(dot).toHaveStyle({ opacity: "1" });
  const row = spaces.getByRole("link", { name: "Atlas", exact: true });
  await row.hover();
  await expect.element(overview).toHaveStyle({ opacity: "1" });
  await expect.element(dot).toHaveStyle({ opacity: "0" });
  await row.click();
  expect(app.path()).toBe(threadPath(atlasLead.id));
  await overview.click();
  expect(app.path()).toBe(`/spaces/${ENVIRONMENT_ID}/atlas`);
});

it("drops a replaced lead from the list as soon as the new one starts", async () => {
  await using app = await openApp({ threads: [oldLead, plain] });
  const lead = app.section("Spaces").getByRole("link", { name: "Borealis", exact: true });
  await expect.element(lead).toHaveAttribute("href", threadPath(oldLead.id));
  await serve([oldLead, newLead, plain]);
  await expect.element(lead).toHaveAttribute("href", threadPath(newLead.id));
  expect(app.recents()).toEqual(["Plain chat"]);
});

it("opens the assistant's current chat, encoding its id", async () => {
  await using app = await openApp({
    friday: { environmentId: ENVIRONMENT_ID, threadId: "thread:friday" },
  });
  const friday = app.sidebar.getByRole("link", { name: "Friday" });
  await expect.element(friday).toHaveAttribute("href", threadPath("thread:friday"));
  expect(threadPath("thread:friday")).toContain("%3A");
});

it("keeps the Spaces filter and sort when returning from a Space", async () => {
  await using app = await openApp({ path: "/spaces", threads: [approval, question] });
  const main = page.getByRole("main");
  const waiting = main.getByRole("button", { name: /^Needs me/ });
  const sort = main.getByRole("button", { name: "Space", exact: true });
  // Another tab saved a sort; its storage event has not reached this tab yet.
  localStorage.setItem(
    "t3code:workspace-spaces:v1",
    JSON.stringify({
      scope: "All",
      column: "Space",
      ascending: true,
    }),
  );
  await waiting.click();
  expect(sort.element().getAttribute("aria-description")).toBe("Ascending");
  await sort.click();
  await main.getByRole("link", { name: /Borealis/ }).click();
  await main.getByRole("link", { name: "Spaces", exact: true }).click();
  await expect.element(waiting).toHaveAttribute("aria-pressed", "true");
  await expect.element(sort).toHaveAttribute("aria-description", "Descending");
  expect(app.path()).toBe("/spaces");
});

it("keeps incomplete PR totals last in both directions and accepts filters when storage is full", async () => {
  await using app = await openApp({ path: "/spaces", threads: [approval, question] });
  await serve([approval, question], 1);
  const main = page.getByRole("main");
  const prs = main.getByRole("button", { name: "PRs", exact: true });
  await prs.click();
  const atlasRow = main.getByRole("link", { name: /Atlas/ });
  await expect.element(atlasRow.getByText("?")).toBeVisible();
  const order = () =>
    main
      .getByRole("link")
      .elements()
      .map((row) => row.textContent);
  expect(order()[0]).toContain("Borealis");
  await prs.click();
  expect(order()[0]).toContain("Borealis");
  await serve([approval, question]);
  await expect.element(atlasRow.getByText("–")).toBeVisible();
  using _full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Storage full", "QuotaExceededError");
  });
  const waiting = main.getByRole("button", { name: /^Needs me/ });
  await waiting.click();
  const sort = main.getByRole("button", { name: "Space", exact: true });
  await sort.click();
  await expect.element(waiting).toHaveAttribute("aria-pressed", "true");
  await expect.element(sort).toHaveAttribute("aria-description", "Ascending");
  // Once a write fits, the saved sort must not undo the earlier unsaved filter.
  _full.mockRestore();
  await sort.click();
  expect(waiting.element().getAttribute("aria-pressed")).toBe("true");
  expect(sort.element().getAttribute("aria-description")).toBe("Descending");
  expect(app.path()).toBe("/spaces");
});

it("asks on Home when the assistant has no chat yet", async () => {
  await using app = await openApp({ path: "/spaces" });
  await app.sidebar.getByRole("button", { name: "Friday" }).click();
  await expect.element(page.getByRole("textbox", { name: /^New chat/ })).toHaveFocus();
});

const toolsSkill = (name: string, extra: Partial<AgentToolsSkill> = {}): AgentToolsSkill => ({
  name,
  providers: [ProviderInstanceId.make(CODEX_PROVIDER.instanceId)],
  settingsEnabled: true,
  enabled: true,
  ...extra,
});
const skillNames = () =>
  [...page.getByRole("main").element().querySelectorAll("li strong")].map(
    (name) => name.textContent,
  );

it("opens Skills on its own page and starts no chat", async () => {
  const lists = Promise.withResolvers<AgentToolsList>();
  using _lists = answerRpc(WS_METHODS.toolsList, () => Effect.promise(() => lists.promise));
  await using app = await openApp({ threads: [plain] });
  await expect.element(app.section("Recents").getByRole("link")).toBeVisible();
  await app.sidebar.getByText("Skills", { exact: true }).click();
  await vi.waitFor(() => expect(app.path()).not.toBe("/"));
  expect(app.path()).toBe("/skills");
  const main = page.getByRole("main");
  await expect.element(main.getByRole("heading", { name: "Skills", level: 1 })).toBeVisible();
  await expect.element(main.getByText("Loading skills")).toBeVisible();
  expect(main.getByText("No skills found").query()).toBeNull();
  lists.resolve({ mcpServers: [], skills: [] });
  await expect.element(main.getByText("No skills found")).toBeVisible();
  expect(app.recents()).toEqual(["Plain chat"]);
});

it("lists every Space's skills, also those the agents' config holds back", async () => {
  using _lists = answerRpc(WS_METHODS.toolsList, ({ projectId }: AgentToolsListInput) =>
    Effect.succeed({
      mcpServers: [],
      skills:
        projectId === atlas.id
          ? [
              toolsSkill("frontend-design", { description: "Build distinctive interfaces" }),
              toolsSkill("pdf", { description: "Read, fill and merge PDF files" }),
              toolsSkill("switched-off", { enabled: false }),
              toolsSkill("idle-agent", { providers: [ProviderInstanceId.make("claude-off")] }),
            ]
          : [toolsSkill("PDF"), toolsSkill("review", { description: "Review a diff" })],
    }),
  );
  await using _app = await openApp({
    path: "/skills",
    providers: [
      // The config names a catalog it has not sent: its skills arrive only on request.
      { ...CODEX_PROVIDER, skills: [], catalogDigest: "held-back" },
      { ...CLAUDE_PROVIDER, instanceId: "claude-off", enabled: false, skills: [] },
    ],
  });
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "review", exact: true }).click();
  await expect.element(main.getByText("Review a diff")).toBeVisible();
  expect(skillNames()).toEqual(["frontend-design", "pdf", "review"]);
  expect(main.getByText("No skills found").query()).toBeNull();
});

it("says when skills could not load, apart from having none", async () => {
  using _lists = answerRpc(WS_METHODS.toolsList, ({ projectId }: AgentToolsListInput) =>
    projectId === atlas.id
      ? Effect.fail(new AgentToolsListError({ message: "Couldn't read the skills." }))
      : Effect.succeed({ mcpServers: [], skills: [toolsSkill("review")] }),
  );
  await using _app = await openApp({ path: "/skills" });
  const main = page.getByRole("main");
  await expect.element(main.getByText("Some skills couldn’t be loaded")).toBeVisible();
  expect(skillNames()).toContain("review");
  expect(main.getByText("No skills found").query()).toBeNull();
});

it("groups Spaces under the owner's names, here and on their other machines", async () => {
  await using app = await openApp({});
  const spaces = app.section("Spaces");
  await app.sidebar.getByRole("button", { name: "New group" }).click();
  await spaces.getByRole("textbox", { name: "Group name" }).fill("Clients");
  await userEvent.keyboard("{Enter}");
  await expect.element(spaces.getByRole("list", { name: "Clients" })).toBeInTheDocument();

  await spaces.getByRole("link", { name: "Atlas" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to group" }).hover();
  await page.getByRole("menuitemradio", { name: "Clients" }).click();
  const clients = spaces.getByRole("list", { name: "Clients" });
  await expect.element(clients.getByRole("link", { name: "Atlas" })).toBeVisible();
  await expect.element(clients.getByRole("link", { name: "Borealis" })).not.toBeInTheDocument();
  await vi.waitFor(() =>
    expect(app.feeds.groups.groups).toEqual([
      { id: expect.any(String), name: "Clients", spaces: [`${ENVIRONMENT_ID}:atlas`] },
    ]),
  );

  // Another machine adds a group and renames this one.
  const [first] = app.feeds.groups.groups;
  app.feeds.groups = {
    version: 1,
    revision: 9,
    groups: [
      { ...first!, name: "Customers" },
      { id: "away", name: "Garden", spaces: [] },
    ],
  };
  const customers = spaces.getByRole("list", { name: "Customers" });
  await vi.waitFor(() => {
    // A return to the window while the last edit is still being saved adds no read of its own.
    window.dispatchEvent(new Event("focus"));
    expect(customers.getByRole("link", { name: "Atlas" }).elements()).toHaveLength(1);
  });

  // Offline edits show at once, and reach the server later.
  app.feeds.fault = "offline";
  await spaces.getByRole("button", { name: "Group actions for Garden" }).click();
  await page.getByRole("menuitem", { name: "Move up" }).click();
  await spaces.getByRole("button", { name: "Group actions for Customers" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await spaces.getByRole("textbox", { name: "Group name" }).fill("Friends");
  await userEvent.keyboard("{Enter}");
  const names = () =>
    spaces
      .getByRole("button", { name: /^Group actions for/ })
      .elements()
      .map((button) => button.getAttribute("aria-label"));
  await vi.waitFor(() =>
    expect(names()).toEqual(["Group actions for Garden", "Group actions for Friends"]),
  );
  app.feeds.fault = null;
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() =>
    expect(app.feeds.groups.groups.map(({ name }) => name)).toEqual(["Garden", "Friends"]),
  );

  await spaces.getByRole("button", { name: "Group actions for Garden" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  await spaces.getByRole("button", { name: "Group actions for Friends" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Confirm" }).click();
  await vi.waitFor(() =>
    expect(app.feeds.groups.groups.map(({ name }) => name)).toEqual(["Garden"]),
  );
  await expect.element(spaces.getByRole("link", { name: "Atlas" })).toBeVisible();
});

it("moves a Space in its group from the keyboard and by a drag that ends on a link", async () => {
  const key = (id: string) => `${ENVIRONMENT_ID}:${id}`;
  await using app = await openApp({
    projects: [atlas, borealis, cobalt],
    groups: {
      version: 1,
      revision: 1,
      groups: [
        { id: "c", name: "Clients", spaces: [key("borealis"), key("atlas"), key("cobalt")] },
      ],
    },
  });
  const clients = app.section("Spaces").getByRole("list", { name: "Clients" });
  const names = ["Atlas", "Borealis", "Cobalt"];
  const link = (name: string) => clients.getByRole("link", { name }).element() as HTMLElement;
  const order = () =>
    clients
      .getByRole("link", { name: /^(Atlas|Borealis|Cobalt)$/ })
      .elements()
      .map((each) => names.find((name) => each.textContent?.endsWith(name)));
  const stored = () => app.feeds.groups.groups[0]?.spaces;
  // Cobalt is pinned, so it stays first.
  await vi.waitFor(() => expect(order()).toEqual(["Cobalt", "Borealis", "Atlas"]));

  link("Atlas").focus();
  await userEvent.keyboard("{Shift>}{F10}{/Shift}");
  await expect.element(page.getByRole("menuitem", { name: "Move down" })).toBeDisabled();
  await page.getByRole("menuitem", { name: "Move up" }).click();
  await vi.waitFor(() => expect(order()).toEqual(["Cobalt", "Atlas", "Borealis"]));
  await vi.waitFor(() => expect(stored()).toEqual([key("atlas"), key("borealis"), key("cobalt")]));

  // Drags one Space onto another, then reports whether the click its release makes there would
  // still open that Space.
  const pointerId = 7;
  const drag = async (from: string, onto: string, end: "drop" | "escape") => {
    // Rows still sliding back from the last drag would be measured mid-slide.
    await vi.waitFor(() => expect(clients.element().getAnimations({ subtree: true })).toEqual([]));
    const start = link(from).getBoundingClientRect();
    const target = link(onto).getBoundingClientRect();
    const y = target.top > start.top ? target.bottom : target.top;
    const pointer = (type: string, at: number, on: EventTarget = document) =>
      on.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          isPrimary: true,
          pointerId,
          clientX: start.left + 8,
          clientY: at,
        }),
      );
    await act(async () => {
      pointer("pointerdown", start.top + 4, link(from));
      pointer("pointermove", start.top + 12);
    });
    await act(async () => {
      pointer("pointermove", y);
    });
    await act(async () => {
      if (end === "drop") pointer("pointerup", y);
      else document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape" }));
    });
    // Added after the drag's own click guard, so it runs after it and sees its verdict.
    let opened = false;
    const look = (event: Event) => {
      opened = !event.defaultPrevented;
      event.preventDefault();
    };
    window.addEventListener("click", look, { capture: true, once: true });
    link(onto).dispatchEvent(
      new PointerEvent("click", { bubbles: true, cancelable: true, pointerId }),
    );
    return opened;
  };

  expect(await drag("Atlas", "Borealis", "escape")).toBe(true);
  expect(order()).toEqual(["Cobalt", "Atlas", "Borealis"]);
  expect(await drag("Atlas", "Borealis", "drop")).toBe(false);
  await vi.waitFor(() => expect(order()).toEqual(["Cobalt", "Borealis", "Atlas"]));
  await vi.waitFor(() => expect(stored()).toEqual([key("borealis"), key("atlas"), key("cobalt")]));

  // A drop on a pinned Space lands among the unpinned ones, not above the pinned Space.
  await drag("Atlas", "Cobalt", "drop");
  await vi.waitFor(() => expect(order()).toEqual(["Cobalt", "Atlas", "Borealis"]));
  await vi.waitFor(() => expect(stored()).toEqual([key("atlas"), key("borealis"), key("cobalt")]));
});

it("offers no Space moves without a groups feed, which alone could keep them", async () => {
  await using app = await openApp({ feed: false });
  await act(async () => {
    const clients = spaceGroups.create("Clients");
    spaceGroups.assign([`${ENVIRONMENT_ID}:borealis`], clients);
    spaceGroups.assign([`${ENVIRONMENT_ID}:atlas`], clients);
    await spaceGroups.sync();
  });
  const clients = app.section("Spaces").getByRole("list", { name: "Clients" });
  await expect.element(clients.getByRole("link", { name: "Atlas" })).toBeVisible();
  (clients.getByRole("link", { name: "Borealis" }).element() as HTMLElement).focus();
  await userEvent.keyboard("{Shift>}{F10}{/Shift}");
  await expect.element(page.getByRole("menuitem", { name: "New thread" })).toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: "Move down" })).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
});

it("says when group edits are only on this machine, and only then", async () => {
  await using app = await openApp({});
  const waiting = app.sidebar.getByText("Waiting to sync");
  const refused = app.sidebar.getByText("Not synced");
  const here = app.sidebar.getByText(/^On this (Mac|device) only$/);
  const tryAgain = app.sidebar.getByRole("button", { name: "Try again" });
  const add = async (name: string) => {
    await app.sidebar.getByRole("button", { name: "New group" }).click();
    await app.section("Spaces").getByRole("textbox", { name: "Group name" }).fill(name);
    await userEvent.keyboard("{Enter}");
  };
  const sync = (done: () => void) =>
    vi.waitFor(() => {
      window.dispatchEvent(new Event("focus"));
      done();
    });

  app.feeds.fault = "offline";
  await add("Clients");
  await expect.element(waiting).toBeVisible();
  app.feeds.fault = 403;
  await sync(() => expect(refused.elements()).toHaveLength(1));
  await expect.element(waiting).not.toBeInTheDocument();
  app.feeds.fault = null;
  await tryAgain.click();
  await expect.element(refused).not.toBeInTheDocument();
  await expect.element(tryAgain).not.toBeInTheDocument();
  expect(app.feeds.groups.groups.map(({ name }) => name)).toEqual(["Clients"]);

  app.feeds.fault = 404;
  await add("Garden");
  await expect.element(here).toBeVisible();
  app.feeds.fault = null;
  await sync(() => expect(here.elements()).toHaveLength(0));
  expect(app.feeds.groups.groups.map(({ name }) => name)).toEqual(["Clients", "Garden"]);

  // The feed is reset, and refuses to have the groups put back on it.
  app.feeds.groups = { version: 1, revision: 0, groups: [] };
  app.feeds.fault = "read-only";
  await sync(() => expect(refused.elements()).toHaveLength(1));
  await spaceGroups.sync();
  app.feeds.fault = null;
  await tryAgain.click();
  await expect.element(refused).not.toBeInTheDocument();
  expect(app.feeds.groups.groups.map(({ name }) => name)).toEqual(["Clients", "Garden"]);
});

it("cancels an empty group name on blur", async () => {
  await using app = await openApp({});
  await app.sidebar.getByRole("button", { name: "New group" }).click();
  const input = app.section("Spaces").getByRole("textbox", { name: "Group name" });
  await expect.element(input).toHaveFocus();
  await userEvent.keyboard("{Tab}");
  await expect.element(input).not.toBeInTheDocument();
  expect(app.feeds.groups.groups).toEqual([]);
});

it("names a new group from a Space's menu, from the keyboard", async () => {
  await using app = await openApp({});
  const atlasRow = app.section("Spaces").getByRole("link", { name: "Atlas" });
  await expect.element(atlasRow).toBeVisible();
  (atlasRow.element() as HTMLElement).focus();
  await userEvent.keyboard("{Shift>}{F10}{/Shift}");
  await page.getByRole("menuitem", { name: "Move to group" }).hover();
  await page.getByRole("menuitem", { name: "New group…" }).click();
  await expect
    .element(app.section("Spaces").getByRole("textbox", { name: "Group name" }))
    .toHaveFocus();
  await userEvent.keyboard("Mine{Enter}");
  await expect
    .element(
      app
        .section("Spaces")
        .getByRole("list", { name: "Mine" })
        .getByRole("link", { name: "Atlas" }),
    )
    .toBeVisible();
});

it.each([
  { action: "Archive thread", type: "thread.archive", failed: /failed to archive/i },
  { action: "Delete", type: "thread.delete", failed: /failed to delete/i },
])("takes a chat off the list at once on $action, and puts it back if refused", async (wanted) => {
  await using app = await openApp({
    threads: [chat("Plain chat", wanted.type), approval],
    hold: (command) => command.type === wanted.type,
  });
  const row = app.section("Recents").getByRole("link", { name: "Plain chat" });
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: wanted.action, exact: true }).click();
  await expect.element(row).not.toBeInTheDocument();
  const sent = () => dispatchedCommands().filter((command) => command.type === wanted.type);
  await vi.waitFor(() => expect(sent()).toHaveLength(1));
  await rejectPendingCommand("Not now");
  await expect.element(page.getByText(wanted.failed)).toBeVisible();
  await expect.element(row).toBeVisible();
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: wanted.action, exact: true }).click();
  await expect.element(row).not.toBeInTheDocument();
  await vi.waitFor(() => expect(sent()).toHaveLength(2));
});

it("N4: an answered item leaves the count at once, shows as handed off while its chat works, then goes", async () => {
  vi.stubEnv("VITE_WORKSPACE_DECISIONS_PATH", "/v1/decisions");
  const details = vi.spyOn(environmentThreadDetails, "pendingRequestsAtom").mockReturnValue(
    Atom.make({
      approvals: [
        {
          requestId: RuntimeRequestId.make("ok"),
          requestKind: "command" as const,
          createdAt: fixtureTime,
          detail: "vp test",
          responseCapability: "live" as const,
        },
      ],
      userInputs: [],
    }),
  );
  try {
    const answered = chat("Ship it", "answered", {
      pendingRuntimeRequest: summary("ok", "command"),
    });
    const cover = shell("Cover design", borealis, { id: ThreadId.make("cover") });
    const run = (requested: string) => ({
      status: "running" as const,
      latestRunId: RunId.make(requested),
      latestRunRequestedAt: DateTime.makeUnsafe(requested),
    });
    const before = run("2026-01-01T00:00:00.000Z");
    const after = run("2126-01-01T00:00:00.000Z");
    await using app = await openApp({
      threads: [answered, cover],
      decisions: [
        {
          id: "cover",
          scope: { environmentId: ENVIRONMENT_ID, projectId: borealis.id, threadId: cover.id },
          source: "agent",
          kind: "decision",
          owner: "agent",
          title: "Which cover?",
          options: [{ label: "Short", instruction: "Use the short cover." }],
          askedAt: Date.UTC(2026, 0),
          updatedAt: Date.UTC(2026, 0),
        },
      ],
    });
    const home = page.getByRole("main");
    const card = (title: string) => home.getByRole("article").filter({ hasText: title });
    const needsMe = app.section("Needs me");
    await expect.element(home.getByText("Two things are ready for you.")).toBeVisible();
    await expect.element(needsMe.getByText("2", { exact: true })).toBeVisible();
    expect(app.recents()).toEqual(["Cover design"]);

    await card("Ship it").getByRole("button", { name: "Approve" }).click();
    await expect.element(home.getByText("One thing is ready for you.")).toBeVisible();
    await expect.element(needsMe.getByText("1", { exact: true })).toBeVisible();
    // The server still lists the request.
    const link = new RegExp(`^/spaces/${ENVIRONMENT_ID}/atlas#request-`);
    const items = () =>
      needsMe
        .getByRole("link")
        .elements()
        .map((item) => item.textContent);
    const handedOff = ["Ship itAtlas · Handed off", "Which cover?Borealis"];
    expect(items()).toEqual(handedOff);
    expect(app.hrefs("Needs me")[0]).toMatch(link);
    expect(app.recents()).toEqual(["Cover design"]);
    await serve([chat("Ship it", "answered", before), cover]);
    expect(items()).toEqual(handedOff);
    expect(app.hrefs("Needs me")[0]).toMatch(link);
    await serve([chat("Ship it", "answered"), cover]);
    expect(items()).toEqual(["Which cover?Borealis"]);
    expect(app.recents().toSorted()).toEqual(["Cover design", "Ship it"]);
    // Work the user asks for later isn't the answer's.
    await serve([chat("Ship it", "answered", after), cover]);
    expect(items()).toEqual(["Which cover?Borealis"]);

    await card("Which cover?").getByRole("button", { name: "Short" }).click();
    await card("Which cover?").getByRole("button", { name: "Confirm and send" }).click();
    await expect.element(home.getByText("Zero things are ready for you.")).toBeVisible();
    await expect.element(needsMe.getByText("All caught up")).toBeVisible();
    expect(items()).toEqual([]);
    await serve([answered, shell("Cover design", borealis, { id: cover.id, ...before })]);
    expect(items()).toEqual(["Ship itAtlas · Handed off", "Which cover?Borealis · Handed off"]);
    await expect.element(needsMe.getByText("All caught up")).not.toBeInTheDocument();

    await serve([chat("Ship it", "answered", before), cover]);
    expect(items()).toEqual(["Ship itAtlas · Handed off"]);
    const store = "t3code:workspace-request-outcomes:v1";
    const [[key, outcome]] = Object.entries<{ at: number }>(
      JSON.parse(localStorage.getItem(store)!),
    ) as [[string, { at: number }]];
    const keep = (changes: object) =>
      act(() => {
        localStorage.setItem(store, JSON.stringify({ [key]: { ...outcome, ...changes } }));
        window.dispatchEvent(new StorageEvent("storage", { key: store }));
      });
    await keep({ at: outcome.at - 16 * 60_000 });
    expect(items()).toEqual([]);
    await keep({ status: "dismissed" });
    expect(items()).toEqual([]);
  } finally {
    details.mockRestore();
    vi.unstubAllEnvs();
  }
});

it("removes a chat from Needs me and its Space as it is archived", async () => {
  await using app = await openApp({
    threads: [chat("Ship it", "waiting", { pendingRuntimeRequest: summary("ok", "command") })],
    hold: (command) => command.type === "thread.archive",
  });
  const row = app.section("Needs me").getByRole("link", { name: /Ship it/ });
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Archive thread", exact: true }).click();
  await expect.element(app.section("Needs me").getByText("All caught up")).toBeVisible();
});

it("renames a chat in place", async () => {
  await using app = await openApp({ threads: [chat("Plain chat", "renamed")] });
  await app.sidebar.getByRole("button", { name: "Thread actions for Plain chat" }).click();
  await page.getByRole("menuitem", { name: "Rename thread" }).click();
  const title = app.sidebar.getByRole("textbox", { name: "Thread title" });
  await expect.element(title).toHaveFocus();
  const name = "Better name".repeat(26);
  await title.fill(name);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "thread.metadata.update", title: name }),
    ),
  );
});

it("keeps settled and snoozed chats behind Show more", async () => {
  const settled = chat("Done chat", "done", {
    settledOverride: "settled",
    settledAt: day("02"),
  });
  const later = chat("Later chat", "later", {
    snoozedAt: day("02"),
    snoozedUntil: DateTime.makeUnsafe("2999-01-01T00:00:00.000Z"),
  });
  await using app = await openApp({ threads: [plain, settled, later] });
  await expect.element(app.section("Recents").getByRole("link")).toBeVisible();
  expect(app.recents()).toEqual(["Plain chat"]);
  await app.sidebar.getByRole("button", { name: "Show more" }).click();
  await vi.waitFor(() => expect(app.recents()).toEqual(["Plain chat", "Later chat", "Done chat"]));
  await app.sidebar.getByRole("button", { name: "Show less" }).click();
  await vi.waitFor(() => expect(app.recents()).toEqual(["Plain chat"]));
});

it("reads older chats again after they fail to load", async () => {
  const settled = (count: number, from: DateTime.Utc) =>
    Array.from({ length: count }, (_, index) => {
      const settledAt = DateTime.subtract(from, { minutes: index });
      return chat("Done chat", `settled-${DateTime.formatIso(settledAt)}`, {
        settledOverride: "settled",
        settledAt,
      });
    });
  let isBroken = true;
  /** Each page read, and whether the server was still failing when it came. */
  const reads: boolean[] = [];
  const page = Promise.withResolvers<void>();
  const older = settled(30, day("01")).map((thread) => thread.source);
  using _ = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads,
    ({ before, limit }: OrchestrationV2GetOlderSettledThreadsInput) => {
      if (limit === 0) return Effect.never;
      reads.push(isBroken);
      if (isBroken)
        return Effect.fail(new OrchestrationV2GetShellSnapshotError({ message: "Not now" }));
      const start = older.findIndex((thread) => thread.id === before.threadId) + 1;
      const threads = older.slice(start, start + limit);
      return Effect.promise(() => page.promise).pipe(
        Effect.as({ snapshotSequence: server.sequence, counts: [], threads }),
      );
    },
  );
  await using app = await openApp({});
  await serve([plain, ...settled(20, day("03"))], older.length);
  const button = (name: string) => app.section("Recents").getByRole("button", { name });
  await button("Show more").click();
  const retry = button("Could not load older threads. Retry");
  await expect.element(retry).toBeVisible();
  // The server heals as the press reaches the page, before the app handles it, so a read sent
  // on its own before the press still fails.
  let pressed = -1;
  document.addEventListener(
    "click",
    () => {
      isBroken = false;
      pressed = reads.length;
    },
    { capture: true, once: true },
  );
  await retry.click();
  const loading = button("Loading");
  await expect.element(loading).toBeVisible();
  // A disabled button keeps a usual click waiting.
  await act(() => (loading.element() as HTMLElement).click());
  page.resolve();
  // One press's worth, as neither later press asked for more.
  await vi.waitFor(() => expect(app.recents()).toHaveLength(26));
  await expect.element(button("Show more")).toBeVisible();
  // The press sent the one read that worked.
  expect(reads.slice(pressed)).toEqual([false]);
});

it("steps through the list from the keyboard", async () => {
  const second = chat("Second chat", "second", { latestUserMessageAt: day("01") });
  await using app = await openApp({
    threads: [atlasLead, plain, second],
    path: threadPath(atlasLead.id),
  });
  await vi.waitFor(() => expect(app.recents()).toHaveLength(2));
  const press = (key: string, code: string, shiftKey: boolean) =>
    act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          code,
          shiftKey,
          [/Mac/.test(navigator.platform) ? "metaKey" : "ctrlKey"]: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  const [first] = app.hrefs("Recents");
  await press("]", "BracketRight", true);
  await vi.waitFor(() => expect(app.path()).toBe(first));
  await press("[", "BracketLeft", true);
  await vi.waitFor(() => expect(app.path()).toBe(threadPath(atlasLead.id)));
});

it("opens over a narrow window and closes on a choice", async () => {
  await using app = await openApp({ threads: [plain], width: 390 });
  await page.getByRole("button", { name: "Toggle main sidebar" }).click();
  const row = page.getByRole("dialog").getByRole("link", { name: "Plain chat" });
  await expect.element(row).toBeVisible();
  await row.click();
  expect(app.path()).toBe(threadPath(plain.id));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

it("moves on from settled chats past those that settled by themselves", async () => {
  const open = chat("Open chat", "parked-1");
  const also = chat("Also chat", "parked-2");
  const settled = chat("Done chat", "parked-3", { settledAt: day("02") });
  await using app = await openApp({
    threads: [atlasLead, open, also, settled],
    path: threadPath(open.id),
  });
  await vi.waitFor(() => expect(app.recents()).toEqual(["Open chat", "Also chat", "Done chat"]));
  // The open chat settles while the other is still on its way.
  const late = Promise.withResolvers<{ readonly sequence: number }>();
  using _ = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
    (command: { readonly threadId: ThreadId }) =>
      command.threadId !== open.id
        ? Effect.promise(() => late.promise)
        : Effect.promise(async () => {
            const done = { settledOverride: "settled", settledAt: day("03") } as const;
            await serve([atlasLead, chat("Open chat", "parked-1", done), also, settled]);
            await vi.waitFor(() => expect(app.recents().at(-1)).toBe("Open chat"));
            return { sequence: server.sequence };
          }),
  );
  const row = app.section("Recents").getByRole("link", { name: "Also chat" });
  await row.click({ modifiers: ["ControlOrMeta"] });
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Settle (2)" }).click();
  await vi.waitFor(() => expect(app.path()).toBe(threadPath(atlasLead.id)));
  late.resolve({ sequence: server.sequence });
});

const several = (id: string) =>
  ["Ash", "Birch", "Cedar"].map((title) => chat(title, `${id}-${title}`));
/** The chats that commands of this type went to, in order. */
const sentTo = (type: string) =>
  dispatchedCommands().flatMap((command) =>
    command.type === type && "threadId" in command ? [command.threadId] : [],
  );

it("selects several chats with Cmd and Shift, until Escape or a plain click", async () => {
  await using app = await openApp({ threads: several("select") });
  using commands = new DisposableStack();
  commands.defer(installChatRouteCommands(app.router));
  const row = (name: string) => app.section("Recents").getByRole("link", { name });
  await row("Ash").click({ modifiers: ["ControlOrMeta"] });
  await row("Cedar").click({ modifiers: ["ControlOrMeta"] });
  expect(app.selected()).toEqual(["Ash", "Cedar"]);
  await row("Cedar").click({ modifiers: ["ControlOrMeta"] });
  expect(app.selected()).toEqual(["Ash"]);
  await row("Ash").click({ modifiers: ["ControlOrMeta"] });
  await row("Ash").click({ modifiers: ["ControlOrMeta"] });
  await row("Cedar").click({ modifiers: ["Shift"] });
  expect(app.selected()).toEqual(["Ash", "Birch", "Cedar"]);
  expect(app.path()).toBe("/");
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(app.selected()).toEqual([]));

  await row("Ash").click({ modifiers: ["ControlOrMeta"] });
  await row("Birch").click();
  expect(app.path()).toBe(threadPath("select-Birch"));
  await vi.waitFor(() => expect(app.selected()).toEqual([]));
});

it.each([
  { action: "Settle", type: "thread.settle", confirmation: null },
  { action: "Archive", type: "thread.archive", confirmation: "Archive 2 threads?" },
  { action: "Delete", type: "thread.delete", confirmation: "Delete 2 threads?" },
])("$action acts once on each selected chat, and keeps the ones it fails for", async (wanted) => {
  const id = `several-${wanted.type}`;
  await using app = await openApp({
    threads: several(id),
    hold: (command) =>
      command.type === wanted.type && "threadId" in command && command.threadId === `${id}-Birch`,
    settings: { confirmThreadArchive: true, confirmThreadDelete: true },
  });
  const row = (name: string) => app.section("Recents").getByRole("link", { name });
  const sent = () => sentTo(wanted.type);
  await row("Ash").click({ modifiers: ["ControlOrMeta"] });
  await row("Birch").click({ modifiers: ["ControlOrMeta"] });
  const choose = async (answer: "Cancel" | "Confirm") => {
    await row("Birch").click({ button: "right" });
    await page.getByRole("menuitem", { name: `${wanted.action} (2)` }).click();
    if (!wanted.confirmation) return;
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog.getByText(wanted.confirmation)).toBeVisible();
    await dialog.getByRole("button", { name: answer }).click();
  };
  if (wanted.confirmation) {
    await choose("Cancel");
    expect(app.selected()).toEqual(["Ash", "Birch"]);
  }
  await choose("Confirm");
  await vi.waitFor(() => expect(sent()).toEqual([`${id}-Ash`, `${id}-Birch`]));
  await rejectPendingCommand("Not now");
  await expect.element(page.getByText("Birch: Not now")).toBeVisible();
  await vi.waitFor(() => expect(app.selected()).toEqual(["Birch"]));
  expect(sent()).toHaveLength(2);

  await row("Birch").click({ button: "right" });
  await expect.element(page.getByRole("menuitem", { name: `${wanted.action} (1)` })).toBeVisible();
  await userEvent.keyboard("{Escape}");
});

it("selects and acts on no chat that is off screen", async () => {
  await using app = await openApp({
    threads: [
      ...several("shown"),
      chat("Ship it", "shown-waiting", { pendingRuntimeRequest: summary("ok", "command") }),
      chat("Done chat", "shown-done", { settledOverride: "settled", settledAt: day("02") }),
    ],
  });
  const row = (name: string | RegExp) => app.sidebar.getByRole("link", { name });
  await app.sidebar.getByRole("button", { name: "Show more" }).click();
  await row("Done chat").click({ modifiers: ["ControlOrMeta"] });
  await app.sidebar.getByRole("button", { name: "Show less" }).click();
  await row(/Ship it/).click({ modifiers: ["ControlOrMeta"] });
  await app.sidebar.getByText(/^Needs me/).click();
  await expect.element(row(/Ship it/)).not.toBeInTheDocument();

  await row("Birch").click({ modifiers: ["Shift"] });
  await expect.element(row("Birch")).toHaveAttribute("data-selected");
  await expect.element(row("Ash")).not.toHaveAttribute("data-selected");
  await row("Birch").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete (1)" }).click();
  await vi.waitFor(() => expect(sentTo("thread.delete")).toEqual(["shown-Birch"]));
});

it.each([
  { action: "Archive", type: "thread.archive" },
  { action: "Delete", type: "thread.delete" },
])("$action leaves out a chat another machine took away first", async ({ action, type }) => {
  const id = `taken-${type}`;
  const threads = several(id);
  await using app = await openApp({
    threads,
    hold: (command) => command.type === type,
    settings: { confirmThreadArchive: true, confirmThreadDelete: true },
  });
  const row = (name: string) => app.section("Recents").getByRole("link", { name });
  // A menu or dialog hides the rows' roles.
  const title = (name: string) => page.getByText(name, { exact: true });
  for (const name of ["Ash", "Birch", "Cedar"])
    await row(name).click({ modifiers: ["ControlOrMeta"] });
  await row("Ash").click({ button: "right" });
  const item = page.getByRole("menuitem", { name: `${action} (3)` });
  await expect.element(item).toBeVisible();
  await serve(threads.slice(0, 2));
  await expect.element(title("Cedar")).not.toBeInTheDocument();
  await item.click();

  const dialog = page.getByRole("alertdialog");
  await expect.element(dialog.getByText(`${action} 2 threads?`)).toBeVisible();
  await expect.element(title("Birch")).toBeInTheDocument();
  await serve([threads[0]!, chat("Birch", `${id}-Birch`, { archivedAt: day("04") })]);
  await expect.element(title("Birch")).not.toBeInTheDocument();
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await vi.waitFor(() => expect(sentTo(type)).toContain(`${id}-Ash`));
  await rejectPendingCommand("Not now");
  await expect.element(page.getByText("Ash: Not now")).toBeVisible();
  expect(sentTo(type)).toEqual([`${id}-Ash`]);
});

it("runs one bulk action at a time, and lets a failed one be tried again", async () => {
  const threads = several("one");
  await using app = await openApp({
    threads,
    hold: (command) =>
      command.type === "thread.delete" && "threadId" in command && command.threadId === "one-Ash",
    settings: { confirmThreadDelete: true },
  });
  const row = (name: string) => app.section("Recents").getByRole("link", { name });
  const dialog = page.getByRole("alertdialog");
  const choose = async (name: string, count: number) => {
    await row(name).click({ button: "right" });
    await page.getByRole("menuitem", { name: `Delete (${count})` }).click();
  };
  for (const name of ["Ash", "Birch", "Cedar"])
    await row(name).click({ modifiers: ["ControlOrMeta"] });
  await choose("Cedar", 3);
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await vi.waitFor(() => expect(sentTo("thread.delete")).toEqual(["one-Ash"]));
  await expect.element(dialog).not.toBeInTheDocument();

  await choose("Cedar", 2);
  await serve(threads.filter(({ title }) => title !== "Birch"));
  await expect.element(page.getByText("Birch", { exact: true })).not.toBeInTheDocument();
  await rejectPendingCommand("Not now");
  await expect.element(page.getByText("Ash: Not now")).toBeVisible();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(sentTo("thread.delete")).toEqual(["one-Ash", "one-Cedar"]);

  await choose("Ash", 1);
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await vi.waitFor(() =>
    expect(sentTo("thread.delete")).toEqual(["one-Ash", "one-Cedar", "one-Ash"]),
  );
  await rejectPendingCommand("Still not now");
  await expect.element(page.getByText("Ash: Still not now")).toBeVisible();
});
