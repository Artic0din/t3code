import { createMemoryHistory } from "@tanstack/react-router";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  ORCHESTRATION_V2_WS_METHODS,
  ThreadId,
  type OrchestrationV2Command,
  type OrchestrationV2ShellStreamItem,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";

import {
  answerRpc,
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  rejectPendingCommand,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";
import { project, shell, summary } from "./fixtures.test-support";
import type { SpaceGroup } from "./spaceGroups";
import { spaceGroups } from "./workspaceSync";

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
const day = (date: string) => DateTime.makeUnsafe(`2026-01-${date}T00:00:00.000Z`);
const pinned = { pinnedAt: day("02"), createdAt: day("01") };

// One connection outlives every test in this file, so what it serves does too.
const server = {
  sequence: 1_000,
  threads: [] as readonly EnvironmentThreadShell[],
  queue: null as Queue.Queue<OrchestrationV2ShellStreamItem> | null,
};
const snapshot = (): OrchestrationV2ShellStreamItem => ({
  kind: "snapshot",
  snapshot: {
    schemaVersion: 1,
    snapshotSequence: server.sequence,
    projects: [atlas, borealis],
    threads: server.threads.map((thread) => thread.source),
    archivedThreads: [],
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
async function serve(threads: readonly EnvironmentThreadShell[]) {
  server.threads = threads;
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
}: {
  readonly threads?: readonly EnvironmentThreadShell[];
  readonly path?: string;
  readonly friday?: { readonly environmentId: string; readonly threadId: string };
  readonly width?: number;
  readonly hold?: (command: OrchestrationV2Command) => boolean;
  readonly groups?: { version: 1; revision: number; groups: readonly SpaceGroup[] };
}) {
  const before = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, 800);
  localStorage.clear();
  spaceGroups.reload();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    confirmThreadArchive: false,
    confirmThreadDelete: false,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await serve(threads);
  const environment = installFakeEnvironment([], { acceptCommands: true, holdCommand: hold });
  const feeds = { groups, offline: false };
  const otherFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : String(input),
      location.href,
    );
    if (pathname === "/v1/friday")
      return friday ? Response.json(friday) : new Response(null, { status: 404 });
    if (pathname !== "/v1/space-groups") return otherFetch(input, init);
    if (feeds.offline) throw new TypeError("offline");
    if (init?.method !== "POST") return Response.json(feeds.groups);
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

it("asks on Home when the assistant has no chat yet", async () => {
  await using app = await openApp({ path: "/spaces" });
  await app.sidebar.getByRole("button", { name: "Friday" }).click();
  await expect.element(page.getByRole("textbox", { name: "Ask Friday anything…" })).toHaveFocus();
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
  app.feeds.offline = true;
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
  app.feeds.offline = false;
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() =>
    expect(app.feeds.groups.groups.map(({ name }) => name)).toEqual(["Garden", "Friends"]),
  );

  await spaces.getByRole("button", { name: "Group actions for Friends" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Confirm" }).click();
  await vi.waitFor(() =>
    expect(app.feeds.groups.groups.map(({ name }) => name)).toEqual(["Garden"]),
  );
  await expect.element(spaces.getByRole("link", { name: "Atlas" })).toBeVisible();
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
  await title.fill("Better name");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "thread.metadata.update", title: "Better name" }),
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
