import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ChatAttachmentId, ThreadId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { BUILT_IN_THEME_IDS } from "@t3tools/shared/themePalettes";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getThemeSnapshot, setAppearanceMode, setTheme } from "~/hooks/useTheme";
import { getRouter } from "~/router";
import { useSidebarPendingFileDropStore } from "~/sidebarPendingFileDropStore";
import { chooseAudioDestination } from "~/speech/voiceConsent";
import { installCustomTheme, removeCustomTheme } from "~/themePalette";
import { parseThemeImport } from "~/vscodeThemeImport";

import bubbles from "./workspace-bubbles.json?raw";

import {
  dispatchedCommands,
  ENVIRONMENT_ID,
  PROJECT_ID,
  installFakeEnvironment,
  rejectPendingCommand,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const dictation = vi.hoisted(() => ({ transcript: Promise.withResolvers<string>() }));
vi.mock(import("~/speech/appleSpeech"), async (original) => ({
  ...(await original()),
  useAppleSpeechLocales: () => ["en-US"],
}));
vi.mock(import("~/speech/browserVoiceInput"), async (original) => ({
  ...(await original()),
  createAppleSpeechVoiceInputPlatform: () => ({
    recorder: {
      uri: "blob:dictation",
      prepareToRecordAsync: async () => {},
      record() {},
      stop: async () => {},
    },
    transcriber: {
      prepare: async () => ({ locale: "en", transcribe: () => dictation.transcript.promise }),
    },
    cancelRecording() {},
    deleteRecording() {},
  }),
}));

/** Dictates on this device until disposed; the transcript waits for `finish`. */
function dictateOnDevice() {
  dictation.transcript = Promise.withResolvers();
  chooseAudioDestination({ kind: "device" });
  return {
    finish: (text: string) => dictation.transcript.resolve(text),
    [Symbol.dispose]: () => chooseAudioDestination(null),
  };
}

async function desktopViewport(): Promise<AsyncDisposable> {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  return { [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height) };
}

function openWorkspace(path = "/") {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  return getRouter(createMemoryHistory({ initialEntries: [path] }));
}

it("keeps the composer outside the scrolling requests on Home and in a Space", async () => {
  await using _viewport = await desktopViewport();
  using _environment = installFakeEnvironment([threadWithHistory("layout", 1)]);
  for (const path of ["/", `/spaces/${ENVIRONMENT_ID}/${PROJECT_ID}`]) {
    const router = openWorkspace(path);
    await router.load();
    await using screen = await render(<AppRoot router={router} />, { router: false });
    const form = screen.container.querySelector<HTMLElement>("[data-home-composer]")!;
    const scroll = screen.container.querySelector<HTMLElement>(
      "[data-workspace-home-scroll], [data-space-scroll]",
    )!;
    for (const width of [1280, 390]) {
      await page.viewport(width, 740);
      await vi.waitFor(() => {
        const dock = form.getBoundingClientRect();
        expect(dock.width).toBeGreaterThan(200);
        expect(dock.right).toBeLessThanOrEqual(width);
        expect(dock.bottom).toBeLessThanOrEqual(740);
        expect(scroll.getBoundingClientRect().bottom).toBeLessThanOrEqual(dock.top);
      });
    }
  }
});

it("mounts Home on the real index route without starting a draft", async () => {
  using _environment = installFakeEnvironment([]);
  const router = openWorkspace();
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(screen.getByRole("textbox", { name: /^New chat/ })).toBeVisible();
  expect(router.state.location.pathname).toBe("/");
  await expect.element(screen.getByTestId("composer-editor")).not.toBeInTheDocument();
});

it("hands pasted, dropped and picked files from Home to one draft, once", async () => {
  using _environment = installFakeEnvironment([]);
  const router = openWorkspace();
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const input = screen.getByRole("textbox", { name: /^New chat/ });
  await expect.element(input).toBeVisible();
  const png = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    ),
    (character) => character.charCodeAt(0),
  );
  const clipboard = new DataTransfer();
  clipboard.items.add(new File([png], "friday-shot.png", { type: "image/png" }));
  await act(async () => {
    input
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }),
      );
  });
  await expect
    .element(screen.getByRole("button", { name: "Remove friday-shot.png" }))
    .toBeVisible();
  const dropped = new DataTransfer();
  dropped.items.add(new File(["dropped"], "dropped.txt", { type: "text/plain" }));
  await act(async () => {
    input
      .element()
      .dispatchEvent(
        new DragEvent("drop", { dataTransfer: dropped, bubbles: true, cancelable: true }),
      );
  });
  await userEvent.upload(
    screen.container.querySelector<HTMLInputElement>('[data-home-composer] input[type="file"]')!,
    new File(["picked"], "picked.txt", { type: "text/plain" }),
  );
  await expect.element(screen.getByRole("button", { name: "Remove picked.txt" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Open draft" }));
  await expect.element(screen.getByRole("img", { name: "friday-shot.png" })).toBeVisible();
  expect(router.state.location.pathname).toMatch(/^\/draft\//);
  await vi.waitFor(() => {
    const drafts = Object.values(useComposerDraftStore.getState().draftsByThreadKey);
    expect(
      drafts.map(({ images, files }) => [...images, ...files].map((attachment) => attachment.name)),
    ).toEqual([["friday-shot.png", "dropped.txt", "picked.txt"]]);
  });
  expect(useSidebarPendingFileDropStore.getState().pending).toEqual([]);
});

it("opens the chat's Space overview from its breadcrumb with the keyboard", async () => {
  const thread = threadWithHistory("space-crumb", 1);
  using _environment = installFakeEnvironment([thread]);
  const path = `/${ENVIRONMENT_ID}/${thread.id}`;
  const router = openWorkspace(path);
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const trail = screen.getByRole("navigation", { name: "Thread breadcrumb" });
  await expect.element(trail.getByRole("link", { name: "Spaces" })).toBeVisible();
  const space = trail.getByRole("link", { name: "render", exact: true });
  await expect.element(space).toHaveAttribute("href", `/spaces/${ENVIRONMENT_ID}/${PROJECT_ID}`);
  (space.element() as HTMLElement).focus();
  await expect.element(space).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/spaces/${ENVIRONMENT_ID}/${PROJECT_ID}`);
  });
  expect(dispatchedCommands().every((command) => command.type === "thread.visit")).toBe(true);
});

it("keeps one breadcrumb in reading order across chats, drafts and a narrow window", async () => {
  const parent = { ...threadWithHistory("crumb-parent", 1), title: "Parent chat" };
  const child = {
    ...threadWithHistory("crumb-child", 1),
    title: "Child chat with a title far too long for a phone",
    providerSubagentOf: parent.id,
  };
  using _environment = installFakeEnvironment([parent, child]);
  const router = openWorkspace(`/${ENVIRONMENT_ID}/${parent.id}`);
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const trail = screen.getByRole("navigation", { name: "Thread breadcrumb" });
  const spaces = trail.getByRole("link", { name: "Spaces" });
  const stock = trail.getByRole("button", { name: "New thread in render" });
  const reachable = () =>
    [...trail.element().querySelectorAll("a, button")]
      .filter((element) => element.checkVisibility())
      .map(
        (element) =>
          element.getAttribute("aria-label") ??
          (element.querySelector('[data-slot="workspace-breadcrumb-text"]') ?? element).textContent,
      );

  await expect.element(spaces).toBeVisible();
  expect(reachable()).toEqual(["Spaces", "render", "Thread actions for Parent chat"]);
  expect(stock.elements()).toEqual([]);
  (spaces.element() as HTMLElement).focus();
  await userEvent.tab();
  await expect.element(trail.getByRole("link", { name: "render", exact: true })).toHaveFocus();
  await userEvent.tab();
  await expect.element(trail.getByRole("button", { name: /^Thread actions/ })).toHaveFocus();

  await router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: child.id },
  });
  await expect.element(trail.getByRole("button", { name: /^Open parent thread/ })).toBeVisible();
  expect(reachable()).toEqual([
    "Spaces",
    "render",
    "Open parent thread: Parent chat",
    `Thread actions for ${child.title}`,
  ]);
  expect(trail.element().querySelector("[data-parent-breadcrumb-ellipsis]")).not.toBeNull();
  const list = trail.element().querySelector("ol")!;
  expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth);

  const draftId = DraftId.make("draft-crumb");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-crumb"),
    });
  await router.navigate({ to: "/draft/$draftId", params: { draftId } });
  await expect.element(stock).toBeVisible();
  await expect.element(spaces).not.toBeInTheDocument();

  await router.navigate({ to: "/" });
  await router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: parent.id },
  });
  await expect.element(spaces).toBeVisible();
  expect(reachable()).toEqual(["Spaces", "render", "Thread actions for Parent chat"]);
});

it("keeps Home, chat, and bubble tails on the same canvas in every appearance", async () => {
  const thread = threadWithHistory("theme-check", 1);
  using _environment = installFakeEnvironment([thread]);
  const path = `/${ENVIRONMENT_ID}/${thread.id}`;
  const router = openWorkspace(path);
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const { theme: selectedTheme, appearanceMode } = getThemeSnapshot();
  const own = installCustomTheme(parseThemeImport(bubbles));
  const loud = installCustomTheme(
    parseThemeImport(
      JSON.stringify({
        version: 1,
        name: "Loud test",
        appearance: "light",
        colors: { canvas: "#ff00ff", toolbar: "#000000", toolbarForeground: "#ffffff" },
        variants: { dark: { canvas: "#00ff00" } },
        css: `
        [data-workspace-area="conversation"], [data-workspace-home-canvas], [data-chat-header] {
          background: linear-gradient(#f0f, #0f0);
        }
        [data-user-message-bubble] { background-color: #14532d; }
        [data-user-message-bubble]::after {
          content: "";
          background-image: radial-gradient(circle, var(--chat-canvas, var(--background)), #14532d);
        }`,
      }),
    ),
  );
  using _themes = {
    [Symbol.dispose]() {
      setTheme(selectedTheme);
      setAppearanceMode(appearanceMode);
      removeCustomTheme(own.id);
      removeCustomTheme(loud.id);
    },
  };

  const conversation = screen.getByRole("region", { name: "Conversation" });
  await expect.element(conversation.getByText("theme-check: question 0")).toBeVisible();
  const bubblesIn = (root: Element) => {
    const sent = root.querySelector("[data-user-message-bubble]")!;
    const received = root.querySelector('[data-message-role="assistant"] [data-thread-find-text]')!;
    return { sent, received };
  };

  for (const [mode, canvas] of [
    ["light", "rgb(248, 249, 252)"],
    ["dark", "rgb(24, 25, 29)"],
  ] as const) {
    setAppearanceMode(mode);
    for (const theme of ["system", ...BUILT_IN_THEME_IDS, own.id, loud.id]) {
      setTheme(theme);
      const root = conversation.element();
      const { sent, received } = bubblesIn(root);
      expect(getComputedStyle(root).backgroundColor, theme).toBe(canvas);
      expect(getComputedStyle(root).backgroundImage, theme).toBe("none");
      expect(getComputedStyle(sent).marginInlineEnd, theme).toBe(theme === own.id ? "8px" : "6px");
      const toggle = screen.container.querySelector(
        "[data-panel-layout-controls] [data-slot='toggle']",
      )!;
      expect(contrastOn(root, toggle), theme).toBeGreaterThan(3);
      if (theme === own.id) {
        expect(getComputedStyle(sent).color).toBe("oklch(1 0 0)");
        expect(getComputedStyle(sent, "::after").backgroundImage).toContain(canvas);
        expect(getComputedStyle(received, "::before").backgroundImage).toContain(canvas);
      } else if (theme === loud.id) {
        expect(getComputedStyle(sent).backgroundColor).toBe("rgb(20, 83, 45)");
        expect(getComputedStyle(sent, "::after").backgroundImage).toContain(canvas);
      } else {
        expect(getComputedStyle(sent, "::after").backgroundImage, theme).toBe("none");
        expect(getComputedStyle(received, "::before").backgroundImage, theme).toBe("none");
      }
    }

    await router.navigate({ to: "/" });
    await expect.element(screen.getByRole("heading", { level: 1 })).toBeVisible();
    const home = screen.container.querySelector("[data-workspace-home-canvas]")!;
    for (const theme of ["system", ...BUILT_IN_THEME_IDS, own.id, loud.id]) {
      setTheme(theme);
      expect(getComputedStyle(home).backgroundColor, theme).toBe(canvas);
      expect(getComputedStyle(home).backgroundImage, theme).toBe("none");
    }
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: {
        environmentId: ENVIRONMENT_ID,
        threadId: thread.id,
      },
    });
    await expect.element(conversation.getByText("theme-check: question 0")).toBeVisible();
  }
});

/** WCAG contrast of an element's text over `surface` and its own background. */
function contrastOn(surface: Element, text: Element) {
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  const luminance = (layers: readonly string[]) => {
    for (const layer of layers) {
      context.fillStyle = layer;
      context.fillRect(0, 0, 1, 1);
    }
    const [red = 0, green = 0, blue = 0] = Array.from(
      context.getImageData(0, 0, 1, 1).data,
      (channel) =>
        channel <= 10 ? channel / 255 / 12.92 : ((channel / 255 + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue + 0.05;
  };
  const ground = [surface, text].map((element) => getComputedStyle(element).backgroundColor);
  const pair = [luminance(ground), luminance([...ground, getComputedStyle(text).color])];
  return Math.max(...pair) / Math.min(...pair);
}

it("reads the sent bubble's colors from the theme and keeps every kind of text legible", async () => {
  const base = threadWithHistory("bubble-text", 2);
  await using _desktop = await desktopViewport();
  const thread = {
    ...base,
    // Two messages in a row, so T3 puts the first one's time beside its bubble.
    items: base.items.flatMap((item) =>
      item.type !== "user_message"
        ? []
        : item.id.endsWith("0")
          ? {
              ...item,
              text: "# Title\n\n[a link](https://example.com) and `code`\n\n```text\nblock\n```",
            }
          : {
              ...item,
              text: "",
              attachments: [
                {
                  type: "image" as const,
                  id: ChatAttachmentId.make("photo"),
                  name: "photo.png",
                  mimeType: "image/png",
                  sizeBytes: 1,
                },
              ],
            },
    ),
  };
  using _environment = installFakeEnvironment([thread]);
  const router = openWorkspace(`/${ENVIRONMENT_ID}/${thread.id}`);
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const { theme: selectedTheme, appearanceMode } = getThemeSnapshot();
  const bundled = parseThemeImport(bubbles);
  const own = installCustomTheme(bundled);
  const recolored = installCustomTheme({
    ...bundled,
    id: "recolored",
    colors: { ...bundled.colors, messageSurface: "#ffe08a", messageForeground: "#1b1a18" },
  });
  using _themes = {
    [Symbol.dispose]() {
      setTheme(selectedTheme);
      setAppearanceMode(appearanceMode);
      removeCustomTheme(own.id);
      removeCustomTheme(recolored.id);
    },
  };
  await expect.element(screen.getByRole("heading", { name: "Title" })).toBeVisible();
  const [bubble, photo] = screen.container.querySelectorAll("[data-user-message-bubble]");
  for (const [theme, mode] of [
    [own, "light"],
    [own, "dark"],
    [recolored, "light"],
  ] as const) {
    setTheme(theme.id);
    setAppearanceMode(mode);
    for (const text of bubble!.querySelectorAll(
      ".chat-markdown :is(h1, h2, h3, p, a, :not(pre) > code)",
    )) {
      expect(contrastOn(bubble!, text), `${theme.id} ${mode} ${text.tagName}`).toBeGreaterThan(4.5);
    }
    const block = bubble!.querySelector(".chat-markdown-codeblock")!;
    const copy = block.querySelector('[aria-label="Copy code"] svg')!;
    expect(contrastOn(block, copy), `${theme.id} ${mode} copy icon`).toBeGreaterThan(3);
    expect(getComputedStyle(bubble!, "::after").backgroundImage).toContain(
      getComputedStyle(bubble!).backgroundColor,
    );
    const beside = bubble!.querySelector(".end-full .text-muted-foreground")!;
    const canvas = screen.container.querySelector("[data-chat-column]")!;
    expect(contrastOn(canvas, beside), `${theme.id} ${mode} time`).toBeGreaterThan(4.5);
    expect(getComputedStyle(photo!).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(getComputedStyle(photo!, "::after").backgroundImage).toBe("none");
  }
});

it("puts a refused archive back in the sidebar and keeps the chat open", async () => {
  await using _viewport = await desktopViewport();
  const thread = { ...threadWithHistory("refused-archive", 1), title: "Refused archive" };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "thread.archive",
  });
  const chatPath = `/${ENVIRONMENT_ID}/${thread.id}`;
  const router = openWorkspace(chatPath);
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const sidebar = screen.getByRole("navigation", { name: "Threads" });
  const row = sidebar.getByRole("link", { name: "Refused archive", exact: true });
  const message = screen.getByText("refused-archive: question 0", { exact: true });
  await expect.element(message).toBeVisible();
  await expect.element(row).toBeVisible();
  await userEvent.click(
    sidebar.getByRole("button", { name: "Thread actions for Refused archive" }),
  );
  await userEvent.click(page.getByRole("menuitem", { name: "Archive thread", exact: true }));
  await expect.element(row).not.toBeInTheDocument();
  await vi.waitFor(() => {
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "thread.archive" }),
    );
  });

  await rejectPendingCommand("Archive refused");
  await expect.element(row).toBeVisible();
  await expect.element(message).toBeVisible();
  expect(router.state.location.pathname).toBe(chatPath);
});

it.each(["recording", "transcribing"] as const)(
  "keeps a chat's dictation %s on Home and back in the chat",
  async (phase) => {
    await using _viewport = await desktopViewport();
    const thread = { ...threadWithHistory(`dictated-${phase}`, 1), title: "Dictated chat" };
    using _environment = installFakeEnvironment([thread]);
    using speech = dictateOnDevice();
    const chatPath = `/${ENVIRONMENT_ID}/${thread.id}`;
    const router = openWorkspace(chatPath);
    await router.load();
    await using screen = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    });
    await userEvent.click(screen.getByRole("button", { name: "Start voice input" }));
    // Strict, so each check also fails on a second pill.
    const pill = screen.getByRole("status", {
      name: phase === "recording" ? "Recording" : "Transcribing…",
    });
    const finish = screen.getByRole("button", { name: "Finish voice input" });
    await expect.element(finish).toBeEnabled();
    if (phase === "transcribing") await userEvent.click(finish);
    await expect.element(pill).toBeVisible();

    await userEvent.click(screen.getByRole("link", { name: "Home", exact: true }));
    await expect.element(screen.getByRole("textbox", { name: /^New chat/ })).toBeVisible();
    await expect.element(pill).toBeVisible();

    await userEvent.click(screen.getByRole("link", { name: thread.title, exact: true }));
    await expect.element(screen.getByTestId("composer-editor")).toBeVisible();
    expect(router.state.location.pathname).toBe(chatPath);
    await expect.element(pill).toBeVisible();

    if (phase === "recording") await userEvent.click(finish);
    await act(async () => speech.finish("dictated words"));
    await expect.element(screen.getByTestId("composer-editor")).toHaveTextContent("dictated words");
    await expect.element(pill).not.toBeInTheDocument();
  },
);

it("keeps focus on the one working sidebar toggle as the sidebar closes and opens", async () => {
  await using _viewport = await desktopViewport();
  using _environment = installFakeEnvironment([]);
  const router = openWorkspace();
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const expectFocusedToggle = (sidebar: "open" | "closed") =>
    vi.waitFor(() => {
      const usable = [...document.querySelectorAll('[data-sidebar="trigger"]')].filter(
        (toggle) => toggle.checkVisibility({ opacityProperty: true }) && !toggle.closest("[inert]"),
      );
      expect(usable).toHaveLength(1);
      expect(usable[0] === document.activeElement).toBe(true);
      expect(usable[0]?.getAttribute("aria-pressed")).toBe(String(sidebar === "open"));
    });
  const toggle = screen.getByRole("button", { name: "Toggle main sidebar" });
  const search = screen.getByRole("button", { name: "Search", exact: true });
  await expect.element(search).toBeVisible();
  toggle.element().focus();
  await expectFocusedToggle("open");
  for (const keys of ["{Enter}", "{ControlOrMeta>}b{/ControlOrMeta}"]) {
    await userEvent.keyboard(keys);
    await expectFocusedToggle("closed");
    await userEvent.keyboard(keys);
    await expectFocusedToggle("open");
  }

  search.element().focus();
  await userEvent.keyboard("{ControlOrMeta>}b{/ControlOrMeta}");
  await expectFocusedToggle("closed");
  await userEvent.keyboard("{Enter}");
  await expectFocusedToggle("open");
});
