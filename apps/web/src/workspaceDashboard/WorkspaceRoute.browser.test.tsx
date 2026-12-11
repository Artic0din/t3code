import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { BUILT_IN_THEME_IDS } from "@t3tools/shared/themePalettes";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { getThemeSnapshot, setAppearanceMode, setTheme } from "~/hooks/useTheme";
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
        colors: { canvas: "#ff00ff" },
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
    ["light", "rgb(253, 251, 249)"],
    ["dark", "rgb(20, 19, 22)"],
  ] as const) {
    setAppearanceMode(mode);
    for (const theme of ["system", ...BUILT_IN_THEME_IDS, own.id, loud.id]) {
      setTheme(theme);
      const root = conversation.element();
      const { sent, received } = bubblesIn(root);
      expect(getComputedStyle(root).backgroundColor, theme).toBe(canvas);
      expect(getComputedStyle(root).backgroundImage, theme).toBe("none");
      if (theme === own.id) {
        expect(getComputedStyle(sent).color).toBe("rgb(255, 255, 255)");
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

it("puts a refused archive back in the sidebar and keeps the chat open", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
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
  const row = screen.getByRole("button", { name: /^Refused archive/ });
  const message = screen.getByText("refused-archive: question 0", { exact: true });
  await expect.element(message).toBeVisible();
  await expect.element(row).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Thread actions for Refused archive" }));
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
