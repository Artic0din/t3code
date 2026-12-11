import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { useSidebarPendingFileDropStore } from "~/sidebarPendingFileDropStore";
import { chooseAudioDestination } from "~/speech/voiceConsent";

import {
  dispatchedCommands,
  ENVIRONMENT_ID,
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

it("mounts Home on the real index route without starting a draft", async () => {
  using _environment = installFakeEnvironment([]);
  const router = openWorkspace();
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(screen.getByRole("textbox", { name: "Ask Friday anything…" })).toBeVisible();
  expect(router.state.location.pathname).toBe("/");
  await expect.element(screen.getByTestId("composer-editor")).not.toBeInTheDocument();
});

it("hands a photo from the Home composer to the native draft", async () => {
  using _environment = installFakeEnvironment([]);
  const router = openWorkspace();
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const input = screen.getByRole("textbox", { name: "Ask Friday anything…" });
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
  await userEvent.click(screen.getByRole("button", { name: "Open Friday draft" }));
  await expect.element(screen.getByRole("img", { name: "friday-shot.png" })).toBeVisible();
  expect(router.state.location.pathname).toMatch(/^\/draft\//);
  expect(useSidebarPendingFileDropStore.getState().pending).toEqual([]);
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
    await expect
      .element(screen.getByRole("textbox", { name: "Ask Friday anything…" }))
      .toBeVisible();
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
