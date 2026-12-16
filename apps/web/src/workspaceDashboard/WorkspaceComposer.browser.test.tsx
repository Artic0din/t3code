import { setup } from "./workspaceDashboard.browser-fixtures";
import { RegistryContext } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import type { ChatComposerHandle } from "~/components/chat/ChatComposer";
import { act, render } from "../../test/render";

import { project, remote, shell } from "./fixtures.test-support";

const configured = vi.hoisted(() => ({ current: null as ScopedThreadRef | null }));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The configured Friday thread comes from a private feed.
vi.mock("./workspaceSync", async (original) => ({
  ...(await original<typeof import("./workspaceSync")>()),
  useFriday: () => configured.current,
}));
const { WorkspaceHomeRoute } = await import("./WorkspaceOutlet");
const { DraftId, useComposerDraftStore } = await import("~/composerDraftStore");
const { ComposerHandleContext } = await import("~/composerHandleContext");

it("attaches Finder file copies without pasting their name and reports an incomplete image", async () => {
  const own = project("clipboard");
  const { registry, detailSubscription } = setup([], [own]);
  using _detail = detailSubscription;
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceHomeRoute hosted={false} />
    </RegistryContext.Provider>,
  );
  const editor = screen.getByRole("textbox", { name: /^New chat/ });
  const copied = new DataTransfer();
  copied.setData("text/plain", "notes.txt");
  copied.items.add(new File(["notes"], "notes.txt", { type: "text/plain" }));
  const paste = new ClipboardEvent("paste", {
    clipboardData: copied,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    editor.element().dispatchEvent(paste);
  });
  expect(paste.defaultPrevented).toBe(true);
  await expect.element(editor).toHaveValue("");
  await expect.element(screen.getByRole("button", { name: "Remove notes.txt" })).toBeVisible();
  const unfinished = new DataTransfer();
  unfinished.items.add(new File([], "phone.png", { type: "image/png" }));
  await act(async () => {
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: unfinished, bubbles: true, cancelable: true }),
      );
  });
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The pasted image has not finished copying. Paste again in a moment.");
  await expect
    .element(screen.getByRole("button", { name: "Remove phone.png" }))
    .not.toBeInTheDocument();
});

it("hands files to a draft that moved to another machine before its composer showed", async () => {
  const own = project("moved");
  const { registry, detailSubscription, state } = setup([], [own]);
  using _detail = detailSubscription;
  const drafts = useComposerDraftStore.getState();
  const draftId = DraftId.make("draft-moved");
  const threadId = ThreadId.make("thread-moved");
  using _draft = { [Symbol.dispose]: () => drafts.clearDraftThread(draftId) };
  state.openDraft.mockImplementation(async (ref) => {
    drafts.setProjectDraftThreadId(ref, draftId, { threadId });
    return { draftId, threadId };
  });
  const attachFilesToThread = vi.fn((thread: ScopedThreadRef, _files: File[]) =>
    thread.environmentId === remote ? Promise.resolve(true) : null,
  );
  const composer = { current: { attachFilesToThread } as Partial<ChatComposerHandle> };
  const root = createRootRoute();
  const draftRoute = createRoute({
    getParentRoute: () => root,
    path: "/draft/$draftId",
    component: () => <WorkspaceHomeRoute hosted={false} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([draftRoute]),
    history: createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }),
  });
  await router.load();
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <ComposerHandleContext value={composer as { current: ChatComposerHandle }}>
        <RouterProvider router={router as never} />
      </ComposerHandleContext>
    </RegistryContext.Provider>,
    { router: false },
  );
  await userEvent.upload(
    screen.container.querySelector<HTMLInputElement>('[data-home-composer] input[type="file"]')!,
    new File(["picked"], "picked.txt", { type: "text/plain" }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Open draft" }));
  await vi.waitFor(() => expect(attachFilesToThread).toHaveBeenCalled());
  expect(attachFilesToThread.mock.lastCall![0].environmentId).toBe(own.environmentId);

  drafts.setDraftThreadContext(draftId, { projectRef: scopeProjectRef(remote, own.id) });
  await vi.waitFor(() => {
    const [thread, files] = attachFilesToThread.mock.lastCall!;
    expect(thread).toMatchObject({ environmentId: remote, threadId });
    expect(files.map((file) => file.name)).toEqual(["picked.txt"]);
  });
});

it("uses the configured Friday chat and keeps its existing unsent text", async () => {
  const own = project("active");
  const destination = project("assistant", remote);
  const friday = shell("Friday", destination);
  const ref = { environmentId: remote, threadId: friday.id };
  const { registry, detailSubscription, state } = setup([friday], [own, destination]);
  using _detail = detailSubscription;
  const { readComposerDraftPrompt } = await import("../composerDraftStore");
  const drafts = useComposerDraftStore.getState();
  drafts.setPrompt(ref, "Existing");
  configured.current = ref;
  const root = createRootRoute();
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <WorkspaceHomeRoute hosted={false} />,
  });
  const chat = createRoute({
    getParentRoute: () => root,
    path: "/$environmentId/$threadId",
    component: () => <div>Assistant chat</div>,
  });
  const router = createRouter({
    routeTree: root.addChildren([home, chat]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  try {
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <RouterProvider router={router as never} />
      </RegistryContext.Provider>,
      { router: false },
    );
    await screen.getByRole("textbox", { name: "Ask Friday anything…" }).fill("Question");
    vi.spyOn(router, "navigate").mockRejectedValueOnce(new Error("Offline"));
    await screen.getByRole("button", { name: "Open Friday draft" }).click();
    await expect.element(screen.getByRole("alert")).toBeVisible();
    expect(readComposerDraftPrompt(ref)).toBe("Existing");
    await screen.getByRole("button", { name: "Open Friday draft" }).click();
    await expect.element(screen.getByText("Assistant chat")).toBeVisible();
    expect(router.history.location.pathname).toBe("/remote/Friday");
    expect(readComposerDraftPrompt(ref)).toBe("Existing\n\nQuestion");
    expect(state.openDraft).not.toHaveBeenCalled();
  } finally {
    drafts.setPrompt(ref, "");
    configured.current = null;
  }
});
