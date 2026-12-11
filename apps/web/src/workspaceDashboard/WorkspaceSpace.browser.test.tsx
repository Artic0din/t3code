import { setup } from "./workspaceDashboard.browser-fixtures";
import { RegistryContext } from "@effect/atom-react";
import { MessageId, ThreadId } from "@t3tools/contracts";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@t3tools/client-runtime/state/threads";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";

import { fixtureTime, local, project, remote, shell } from "./fixtures.test-support";

import { makeThreadProjectionFixture } from "../test-fixtures";

const { WorkspaceSpace } = await import("./WorkspaceSpace");
const { threadEnvironment } = await import("../state/threads");

it("S9: clears the prompt and file when navigating between Spaces with the same id on different machines", async () => {
  const first = project("shared", local);
  const second = project("shared", remote);
  const { registry, detailSubscription } = setup([], [first, second]);
  using _detail = detailSubscription;
  const space = (p: typeof first) => (
    <RegistryContext.Provider value={registry}>
      <WorkspaceSpace projectRef={{ environmentId: p.environmentId, projectId: p.id }} />
    </RegistryContext.Provider>
  );
  await using screen = await render(space(first));
  const editor = screen.getByRole("textbox");
  await editor.fill("First machine only");
  const payload = new DataTransfer();
  payload.items.add(new File(["draft"], "first.txt", { type: "text/plain" }));
  await act(async () => {
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: payload, bubbles: true, cancelable: true }),
      );
  });
  await expect.element(screen.getByRole("button", { name: "Remove first.txt" })).toBeVisible();
  await screen.rerender(space(second));
  await expect.element(editor).toHaveValue("");
  await expect
    .element(screen.getByRole("button", { name: "Remove first.txt" }))
    .not.toBeInTheDocument();
});

it.each(["cached", "paged"] as const)(
  "S5: shows the named lead's last reply from %s detail and reads only that lead",
  async (source) => {
    const owner = project("atlas", local, "Atlas");
    const lead = shell("Atlas lead", owner, { latestVisibleMessage: null });
    const peer = shell("Update the logo", owner);
    const { registry, detailSubscription, state } = setup([lead, peer], [owner]);
    using _detail = detailSubscription;
    const when = DateTime.makeUnsafe(fixtureTime);
    const message = {
      id: MessageId.make("reply"),
      threadId: lead.id,
      runId: null,
      nodeId: null,
      role: "assistant" as const,
      createdBy: "agent" as const,
      creationSource: "provider" as const,
      text: "The release is ready.",
      attachments: [],
      streaming: false,
      createdAt: when,
      updatedAt: when,
    };
    const projection = makeThreadProjectionFixture();
    const prompt = {
      ...message,
      role: "user" as const,
      id: MessageId.make("prompt"),
      text: "Check CI",
    };
    const inherited = {
      ...message,
      id: MessageId.make("inherited"),
      threadId: ThreadId.make("previous-thread"),
      text: "Inherited reply",
    };
    const known: EnvironmentThreadState = {
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      status: source === "cached" ? "cached" : "live",
      data: Option.some({ ...projection, messages: [message, prompt, inherited] }),
    };
    const initial: EnvironmentThreadState =
      source === "cached"
        ? known
        : {
            ...known,
            data: Option.some({ ...projection, messages: [prompt, inherited] }),
            history: { ...known.history, historyCursor: "one-page", hasMoreHistory: true },
          };
    const detail = Atom.make(AsyncResult.success(initial));
    using loadEarlier = vi
      .spyOn(threadEnvironment.loadEarlierHistory, "run")
      .mockImplementation((_, target) =>
        Effect.sync(() => {
          expect(target).toEqual({ environmentId: local, input: { threadId: lead.id } });
          registry.set(detail, AsyncResult.success(known));
          return { _tag: "loaded" } as const;
        }),
      );
    state.detailStream.mockReturnValue(detail);
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <WorkspaceSpace projectRef={{ environmentId: owner.environmentId, projectId: owner.id }} />
      </RegistryContext.Provider>,
      { router: "/" },
    );
    await expect.element(screen.getByText("The release is ready.")).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Open lead chat" }))
      .toHaveAttribute("href", `/${local}/Atlas%20lead`);
    expect(loadEarlier).toHaveBeenCalledTimes(source === "paged" ? 1 : 0);
    expect(state.detailStream.mock.calls).not.toHaveLength(0);
    expect(state.detailStream.mock.calls.every(([, id]) => id === lead.id)).toBe(true);
    await screen.getByRole("button", { name: /^Chats/ }).click();
    await expect.element(screen.getByText("The release is ready.")).not.toBeInTheDocument();
  },
);

it("S4: shows a count on all six tabs even when the Space is empty", async () => {
  const owner = project("empty");
  const { registry, detailSubscription } = setup([], [owner]);
  using _detail = detailSubscription;
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceSpace projectRef={{ environmentId: owner.environmentId, projectId: owner.id }} />
    </RegistryContext.Provider>,
  );
  const tabs = screen.getByRole("navigation", { name: "Space sections" });
  for (const label of ["Overview", "Chats", "PRs", "Files", "Meetings", "Automations"]) {
    await expect
      .element(tabs.getByRole("button", { name: new RegExp(`^${label}\\s*0$`) }))
      .toBeVisible();
  }
});
