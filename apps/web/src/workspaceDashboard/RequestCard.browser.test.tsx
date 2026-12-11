import { receiptHost, setup } from "./workspaceDashboard.browser-fixtures";
import type {
  PendingThreadRequests,
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import { CommandId, RuntimeRequestId } from "@t3tools/contracts";
import type { EnvironmentThread } from "@t3tools/client-runtime/state/shell";
import { RegistryContext } from "@effect/atom-react";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { ReplyIcon } from "lucide-react";
import { look } from "../../test/look";
import { act, fakeTimers, render, type Screen } from "../../test/render";
import { fixtureTime, local, project, remote, shell, summary } from "./fixtures.test-support";
import { requestKey } from "./model";

const { ConfirmDialogHost } = await import("../components/ConfirmDialogHost");
const { Button } = await import("../components/ui/button");
const { ToastProvider, toastManager } = await import("../components/ui/toast");
const { WorkspaceHomeRoute } = await import("./WorkspaceOutlet");
const { WorkspaceDecisionsProvider } = await import("./WorkspaceDecisions");
const { WorkspaceSpace } = await import("./WorkspaceSpace");
const { persistDecisionDisposition, readDecisionHistory } = await import("./decisionQueue/history");
const { environmentThreadDetails } = await import("../state/threads");
const { readOutcome, writeOutcome } = await import("./requestOutcomes");

const approval: ThreadPendingApproval = {
  requestId: RuntimeRequestId.make("ask"),
  requestKind: "command",
  createdAt: fixtureTime,
  detail: "rg --files src",
  reason: "Lists the files to check.",
  responseCapability: "live",
  supportsFeedback: true,
};

const question: ThreadPendingUserInput = {
  requestId: RuntimeRequestId.make("ask"),
  createdAt: fixtureTime,
  responseCapability: "live",
  dismissible: true,
  questions: [
    {
      id: "path",
      header: "Path",
      question: "Where should it open?",
      multiSelect: false,
      allowCustomAnswer: true,
      options: [
        { label: "Project root", description: "Project root" },
        { label: "Home", description: "Home" },
      ],
    },
  ],
};

const ok = { approvals: [approval], userInputs: [] } satisfies PendingThreadRequests;
const ask = { approvals: [], userInputs: [question] } satisfies PendingThreadRequests;
const gone = { approvals: [], userInputs: [] } satisfies PendingThreadRequests;

/** One thread that waits for the user. */
function one(
  requests: PendingThreadRequests = ok,
  title = "Check files",
  workspace?: Parameters<typeof setup>,
) {
  const own = project("local");
  const kind = requests.approvals.length > 0 ? "command" : "user_input";
  const [threads, projects] = workspace ?? [
    [shell(title, own, { pendingRuntimeRequest: summary("ask", kind) })],
    [own],
  ];
  const thread = threads[0]!;
  const fixture = setup(threads, projects);
  const ref = { environmentId: thread.environmentId, threadId: thread.id };
  const atom = fixture.detail(ref);
  fixture.registry.set(atom, requests);
  const wrap = (children: ReactNode) => (
    <RegistryContext.Provider value={fixture.registry}>
      <ToastProvider timeout={0}>
        <WorkspaceDecisionsProvider>{children}</WorkspaceDecisionsProvider>
        <ConfirmDialogHost />
      </ToastProvider>
    </RegistryContext.Provider>
  );
  const spaceOf = ({ id }: typeof own) =>
    wrap(<WorkspaceSpace projectRef={{ environmentId: local, projectId: id }} />);
  return {
    ...fixture,
    [Symbol.dispose]() {
      toastManager.close();
      fixture.detailSubscription.mockRestore();
    },
    key: requestKey({ ref, requestId: approval.requestId }),
    thread,
    // New elements each time, so a rerender reads the threads again.
    get home() {
      return wrap(<WorkspaceHomeRoute hosted={false} />);
    },
    get space() {
      return spaceOf(own);
    },
    spaceOf,
    /** The host settles the request and the thread stops asking. */
    settle() {
      fixture.state.threads = [shell(title, own)];
      return act(() => fixture.registry.set(atom, gone));
    },
    pending: (next: PendingThreadRequests) => act(() => fixture.registry.set(atom, next)),
  };
}

class FixtureError extends Schema.TaggedError<FixtureError, { readonly brand: unique symbol }>()(
  "FixtureError",
  { message: Schema.String },
) {}

const failed = (message: string) => Effect.fail(new FixtureError({ message }));

it("D1: an approval shows the command it would run and why", async () => {
  using test = one();
  await using screen = await render(test.home);
  const card = screen.getByRole("article");
  await expect.element(card.getByText("rg --files src")).toBeVisible();
  await expect.element(card.getByText("Lists the files to check.")).toBeVisible();
});

it("D2: Approve, Always allow and Decline each send that decision", async () => {
  using test = one({
    approvals: [
      {
        ...approval,
        options: [
          { decision: "decline", label: "Decline" },
          { decision: "accept", label: "Approve" },
          { decision: "acceptForSession", label: "Always allow" },
        ],
      },
    ],
    userInputs: [],
  });
  test.state.approve.mockReturnValue(failed("Not yet"));
  await using screen = await render(test.home);
  const card = screen.getByRole("article");
  for (const name of ["Approve", "Always allow", "Decline"]) {
    await card.getByRole("button", { name, exact: true }).click();
    await expect
      .element(card.getByRole("alert"))
      .toHaveTextContent(`Couldn’t send “${name}”. Not yet`);
  }
  expect(test.state.approve.mock.calls.map(([target]) => target.input.decision)).toEqual([
    "accept",
    "acceptForSession",
    "decline",
  ]);
});

it("D3: a question shows a button for each answer, and D5: the one you press goes to the agent", async () => {
  using test = one(ask);
  await using screen = await render(test.home);
  const card = screen.getByRole("article");
  await expect.element(card.getByRole("button", { name: "Project root" })).toBeVisible();
  await card.getByRole("button", { name: "Home", exact: true }).click();
  await expect.element(card.getByText("Sent “Home”", { exact: true })).toBeVisible();
  expect(test.state.answer).toHaveBeenCalledExactlyOnceWith({
    environmentId: local,
    input: {
      threadId: test.thread.id,
      requestId: "ask",
      answers: { path: "Home" },
      commandId: expect.any(String),
    },
  });
});

it("D4: Other… takes a typed answer, and D5: sends it to the agent", async () => {
  using test = one(ask);
  await using screen = await render(test.home);
  const card = screen.getByRole("article");
  await card.getByRole("button", { name: "Other…" }).click();
  await card.getByRole("textbox", { name: "Your answer" }).fill("./docs");
  await card.getByRole("button", { name: "Send", exact: true }).click();
  await expect.element(card.getByText("Sent “./docs”", { exact: true })).toBeVisible();
  expect(test.state.answer.mock.calls[0]?.[0].input.answers).toEqual({ path: "./docs" });
});

it("D2: draws a card's actions at T3's own extra-small button size", async () => {
  using test = one({
    approvals: [{ ...approval, options: [{ decision: "accept", label: "Approve" }] }],
    userInputs: [],
  });
  await using screen = await render(
    <>
      {test.home}
      {/* The dashboard's colors, and none of its rules for cards. */}
      <div data-workspace-area="space">
        <Button size="xs-multiline" data-testid="plain">
          Approve
        </Button>
        <Button variant="outline" size="xs-multiline" data-testid="plain-outline">
          <ReplyIcon aria-hidden />
          Reply
        </Button>
      </div>
    </>,
  );
  const card = screen.getByRole("article");
  // Older rules outside this check still set the weight and the outline's border on a card.
  const size = (element: Element) => {
    const { fontWeight: _weight, borderColor: _border, ...rest } = look(element);
    return rest;
  };
  const approve = card.getByRole("button", { name: "Approve", exact: true });
  await expect.element(approve).toBeVisible();
  expect(size(approve.element())).toEqual(size(screen.getByTestId("plain").element()));
  const reply = card.getByRole("button", { name: "Reply", exact: true });
  expect(size(reply.element())).toEqual(size(screen.getByTestId("plain-outline").element()));
});

it("D2: wraps an action's long label inside the card", async () => {
  const label = `Allow${"_everything".repeat(30)}`;
  using test = one({
    approvals: [{ ...approval, options: [{ decision: "accept", label }] }],
    userInputs: [],
  });
  await using screen = await render(test.home);
  const card = screen.getByRole("article");
  const action = card.getByRole("button", { name: label, exact: true });
  await expect.element(action).toBeVisible();
  const { right } = action.element().getBoundingClientRect();
  expect(right).toBeLessThanOrEqual(card.element().getBoundingClientRect().right);
});

it("D6: Reply queues a message and leaves the approval open", async () => {
  using test = one();
  await using screen = await render(test.home);
  const card = screen.getByRole("article");
  await card.getByRole("button", { name: "Reply" }).click();
  await card.getByRole("textbox", { name: "Reply" }).fill("  Skip the tests folder.  ");
  await card.getByRole("button", { name: "Send", exact: true }).click();
  await expect
    .element(card.getByText(/Reply sent .+ The agent reads it when this turn ends\./))
    .toBeVisible();
  expect(test.state.reply).toHaveBeenCalledExactlyOnceWith({
    environmentId: local,
    input: {
      commandId: expect.any(String),
      threadId: test.thread.id,
      message: {
        messageId: expect.any(String),
        role: "user",
        text: "Skip the tests folder.",
        attachments: [],
      },
      runtimeMode: test.thread.runtimeMode,
      interactionMode: test.thread.interactionMode,
      modelSelection: test.thread.modelSelection,
      dispatchMode: "queue",
    },
  });
  expect(test.state.approve).not.toHaveBeenCalled();
  await expect.element(card.getByRole("button", { name: "Approve", exact: true })).toBeEnabled();
  await expect.element(card.getByRole("button", { name: "Decline", exact: true })).toBeEnabled();
});

it("D6: Reply is there for an approval that takes no feedback with a decline", async () => {
  using test = one({ approvals: [{ ...approval, supportsFeedback: false }], userInputs: [] });
  await using screen = await render(test.home);
  await expect.element(screen.getByRole("button", { name: "Reply" })).toBeEnabled();
});

it("D6: a reply that fails says so and retries with the same IDs", async () => {
  using test = one();
  test.state.reply.mockReturnValueOnce(failed("Host is disconnected"));
  await using screen = await render(test.home);
  const card = screen.getByRole("article");
  await card.getByRole("button", { name: "Reply" }).click();
  await card.getByRole("textbox", { name: "Reply" }).fill("Skip the tests folder.");
  await card.getByRole("button", { name: "Send", exact: true }).click();
  await expect
    .element(card.getByRole("alert"))
    .toHaveTextContent("Couldn’t send the reply. Host is disconnected");
  await card.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.element(card.getByText(/^Reply sent/)).toBeVisible();
  expect(test.state.reply).toHaveBeenCalledTimes(2);
  expect(test.state.reply.mock.calls[1]).toEqual(test.state.reply.mock.calls[0]);
});

it("D6: the same reply sent twice on purpose is two messages", async () => {
  using test = one();
  await using screen = await render(test.home);
  const card = screen.getByRole("article");
  for (const sent of [1, 2]) {
    await card.getByRole("button", { name: "Reply" }).click();
    await card.getByRole("textbox", { name: "Reply" }).fill("Again");
    await card.getByRole("button", { name: "Send", exact: true }).click();
    await vi.waitFor(() => expect(test.state.reply).toHaveBeenCalledTimes(sent));
    await expect.element(card.getByText(/^Reply sent/)).toBeVisible();
  }
  const [first, second] = test.state.reply.mock.calls.map(([target]) => target.input);
  expect(second.commandId).not.toBe(first.commandId);
  expect(second.message.messageId).not.toBe(first.message.messageId);
});

it("D6: a reply stays in its box until it is sent", async () => {
  using test = one();
  const host = Promise.withResolvers<void>();
  test.state.reply.mockReturnValueOnce(Effect.promise(() => host.promise));
  await using screen = await render(test.home);
  const card = screen.getByRole("article");
  await card.getByRole("button", { name: "Reply" }).click();
  const box = card.getByRole("textbox", { name: "Reply" });
  await box.fill("Skip the tests folder.");
  await card.getByRole("button", { name: "Send", exact: true }).click();
  await expect.element(card.getByText("Sending…")).toBeVisible();
  await expect.element(box).toHaveValue("Skip the tests folder.");
  await expect.element(box).toBeDisabled();
  host.resolve();
  await expect.element(card.getByText(/^Reply sent/)).toBeVisible();
  await expect.element(box).not.toBeInTheDocument();
});

it("D6: a reply this device can't save keeps its text and isn't sent", async () => {
  using test = one();
  await using screen = await render(test.home);
  const card = screen.getByRole("article");
  await card.getByRole("button", { name: "Reply" }).click();
  const box = card.getByRole("textbox", { name: "Reply" });
  await box.fill("Skip the tests folder.");
  const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  try {
    await card.getByRole("button", { name: "Send", exact: true }).click();
    await expect.element(page.getByText("Couldn’t send the reply")).toBeVisible();
  } finally {
    full.mockRestore();
  }
  await expect.element(box).toHaveValue("Skip the tests folder.");
  expect(test.state.reply).not.toHaveBeenCalled();
});

async function failReply(test: ReturnType<typeof one>, screen: Screen) {
  test.state.reply.mockReturnValueOnce(failed("Host is disconnected"));
  const card = screen.getByRole("article");
  await card.getByRole("button", { name: "Reply" }).click();
  await card.getByRole("textbox", { name: "Reply" }).fill("Skip the tests folder.");
  await card.getByRole("button", { name: "Send", exact: true }).click();
  await expect
    .element(card.getByRole("alert"))
    .toHaveTextContent("Couldn’t send the reply. Host is disconnected");
}

it("D6: a failed reply can still be sent after its request is answered elsewhere", async () => {
  using test = one();
  await using screen = await render(test.home);
  await failReply(test, screen);
  await test.settle();
  await screen.rerender(test.home);
  const unsent = screen.getByRole("article");
  await expect.element(unsent.getByText("Skip the tests folder.", { exact: true })).toBeVisible();
  await expect.element(unsent.getByRole("link", { name: "Open chat" })).toBeVisible();
  await expect.element(screen.getByText("No pending requests")).not.toBeInTheDocument();
  await unsent.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.element(screen.getByText("No pending requests")).toBeVisible();
  expect(test.state.reply).toHaveBeenCalledTimes(2);
  expect(test.state.reply.mock.calls[1]).toEqual(test.state.reply.mock.calls[0]);
});

it("D6: a failed reply stays after a new request replaces its own, until it is discarded", async () => {
  using test = one();
  await using screen = await render(test.home);
  await failReply(test, screen);
  test.state.threads = [
    shell("Check files", project("local"), { pendingRuntimeRequest: summary("second", "command") }),
  ];
  await screen.rerender(test.home);
  const text = screen.getByText("Skip the tests folder.", { exact: true });
  await expect.element(text).toBeVisible();
  expect(screen.getByRole("article").all()).toHaveLength(2);
  await screen.getByRole("button", { name: "Discard reply" }).click();
  await expect.element(text).not.toBeInTheDocument();
  await screen.rerender(test.home);
  expect(screen.getByRole("article").all()).toHaveLength(1);
  expect(test.state.reply).toHaveBeenCalledTimes(1);
});

it("D6: a failed reply waits more than a day", async () => {
  using _clock = fakeTimers();
  using test = one();
  await using screen = await render(test.home);
  await act(() =>
    writeOutcome(test.key + ":reply", {
      ...described(test),
      kind: "reply",
      status: "failed",
      label: "the reply",
      payload: { type: "reply", text: "Skip the tests folder." },
    }),
  );
  vi.setSystemTime(vi.getMockedSystemTime()!.valueOf() + 25 * 3_600_000);
  await act(() => vi.advanceTimersByTime(60_000));
  expect(screen.getByRole("button", { name: "Retry" }).query()).not.toBeNull();
});

/** Another window with an answer or a reply on its way. */
function otherWindow(key: string) {
  const name = "t3.workspace.request.send." + key;
  const { promise, resolve } = Promise.withResolvers<void>();
  void navigator.locks.request(name, () => promise);
  return {
    /** It finishes, and then this window has its turn. */
    async finish() {
      resolve();
      await navigator.locks.request(name, () => undefined);
    },
    [Symbol.dispose]: resolve,
  };
}

it("D8: an answer another window is sending can't be given here too", async () => {
  using test = one();
  using other = otherWindow(test.key);
  await using screen = await render(test.home);
  await act(() =>
    writeOutcome(test.key, {
      ...described(test),
      status: "sending",
      label: "“Decline”",
      commandId: CommandId.make("theirs"),
      payload: { type: "approval", decision: "decline" },
    }),
  );
  const card = screen.getByRole("article");
  await expect.element(card.getByText("Sending…")).toBeVisible();
  await expect.element(card.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  // It closed without saying how that went.
  await other.finish();
  await expect.element(card.getByRole("alert")).toHaveTextContent("Couldn’t confirm the response.");
  await card.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.element(card.getByText("Sent “Decline”", { exact: true })).toBeVisible();
  expect(test.state.approve.mock.calls.map(([target]) => target.input)).toMatchObject([
    { commandId: "theirs", decision: "decline" },
  ]);
});

it("D8: an answer pressed in two windows at once is sent by one", async () => {
  using test = one();
  using other = otherWindow(test.key);
  await using screen = await render(test.home);
  await screen.getByRole("button", { name: "Approve", exact: true }).click();
  await act(() =>
    writeOutcome(test.key, { ...described(test), status: "sent", label: "“Decline”" }),
  );
  await other.finish();
  await expect.element(screen.getByText("Sent “Decline”", { exact: true })).toBeVisible();
  expect(test.state.approve).not.toHaveBeenCalled();
});

it("D6: the same reply in two windows has one ID", async () => {
  using test = one();
  const replyKey = test.key + ":reply";
  using other = otherWindow(replyKey);
  await using screen = await render(test.home);
  const card = screen.getByRole("article");
  await card.getByRole("button", { name: "Reply" }).click();
  await card.getByRole("textbox", { name: "Reply" }).fill("Skip the tests folder.");
  await card.getByRole("button", { name: "Send", exact: true }).click();
  await act(() =>
    writeOutcome(replyKey, {
      ...described(test),
      kind: "reply",
      status: "unconfirmed",
      label: "the reply",
      commandId: CommandId.make("theirs"),
      payload: { type: "reply", text: "Skip the tests folder." },
    }),
  );
  await other.finish();
  await expect.element(card.getByRole("alert")).toHaveTextContent("Couldn’t confirm the reply.");
  expect(test.state.reply).not.toHaveBeenCalled();
  await card.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.element(card.getByText(/^Reply sent/)).toBeVisible();
  await expect.element(card.getByRole("textbox", { name: "Reply" })).not.toBeInTheDocument();
  expect(test.state.reply.mock.calls.map(([target]) => target.input.commandId)).toEqual(["theirs"]);
});

it("D6: a window that hasn't shown another's reply yet doesn't send it again", async () => {
  using _clock = fakeTimers();
  using test = one();
  const replyKey = test.key + ":reply";
  await using screen = await render(test.home);
  const card = screen.getByRole("article");
  await card.getByRole("button", { name: "Reply" }).click();
  await card.getByRole("textbox", { name: "Reply" }).fill("Skip the tests folder.");
  // The other window's write, which this window hears of only later.
  const outcomes = "t3code:workspace-request-outcomes:v1";
  const theirs = {
    ...described(test),
    kind: "reply",
    status: "sent",
    at: vi.getMockedSystemTime()!.valueOf(),
    label: "the reply",
    payload: { type: "reply", text: "Skip the tests folder." },
  };
  window.localStorage.setItem(outcomes, JSON.stringify({ [replyKey]: theirs }));
  const send = card.getByRole("button", { name: "Send", exact: true }).element();
  await act(() => (send as HTMLButtonElement).click());
  await otherWindow(replyKey).finish();
  expect(test.state.reply).not.toHaveBeenCalled();
  await act(() => window.dispatchEvent(new StorageEvent("storage", { key: outcomes })));
  await expect.element(card.getByText(/^Reply sent/)).toBeVisible();
});

it("D7: a Space shows what was sent from it after its last request", async () => {
  using test = one();
  await using space = await render(test.space);
  await space.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.element(space.getByText("Sent “Approve”", { exact: true })).toBeVisible();
  await test.settle();
  await space.rerender(test.space);
  await expect.element(space.getByText("Waiting on you")).not.toBeInTheDocument();
  await expect.element(space.getByText("Sent “Approve”", { exact: true })).toBeVisible();
});

it("D7: a chat's receipt stays in the Space its request was in, its lead's", async () => {
  const own = project("local");
  const other = project("other");
  const lead = shell("Lead", own, { pinnedAt: DateTime.makeUnsafe(fixtureTime) });
  const child = (waits: boolean) =>
    shell("Check files", other, {
      lineage: { rootThreadId: lead.id, parentThreadId: lead.id, relationshipToParent: "subagent" },
      pendingRuntimeRequest: waits ? summary("ask", "command") : null,
    });
  using test = one(ok, "Check files", [
    [child(true), lead],
    [own, other],
  ]);
  await using space = await render(test.space);
  await space.getByRole("button", { name: "Approve", exact: true }).click();
  const receipt = space.getByText("Sent “Approve”", { exact: true });
  await expect.element(receipt).toBeVisible();
  test.state.threads = [child(false), lead];
  await test.pending(gone);
  await space.rerender(test.space);
  await expect.element(receipt).toBeVisible();
  await space.rerender(test.spaceOf(other));
  await expect.element(space.getByRole("heading", { name: "other" })).toBeVisible();
  await expect.element(receipt).not.toBeInTheDocument();
});

it("D7: an answer in a Space shows on Home", async () => {
  using test = one();
  await using space = await render(test.space);
  await space.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.element(space.getByText("Sent “Approve”", { exact: true })).toBeVisible();
  await space.unmount();
  await using home = await render(test.home);
  await expect.element(home.getByText("Sent “Approve”", { exact: true })).toBeVisible();
  expect(test.state.approve).toHaveBeenCalledTimes(1);
});

it("D8: an answered card shows Sent, the time and View, after the thread stops asking", async () => {
  using test = one();
  await using screen = await render(test.home);
  const card = screen.getByRole("article");
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await vi.waitFor(() => expect(test.state.approve).toHaveBeenCalled());
  await test.settle();
  await screen.rerender(test.home);
  await expect.element(card.getByText("Sent “Approve”", { exact: true })).toBeVisible();
  await expect.element(card.getByRole("status").getByText(/^\d{1,2}:\d\d/)).toBeVisible();
  await expect
    .element(card.getByRole("link", { name: "View" }))
    .toHaveAttribute("href", "/local/Check%20files");
  await expect
    .element(card.getByRole("button", { name: "Approve", exact: true }))
    .not.toBeInTheDocument();
});

it("D8: an answer T3 couldn't deliver says so instead of Sent", async () => {
  using test = one();
  const chat = Atom.make<EnvironmentThread | null>(null);
  const details = vi.spyOn(environmentThreadDetails, "threadAtom").mockReturnValue(chat);
  try {
    await using screen = await render(test.home);
    const card = screen.getByRole("article");
    await card.getByRole("button", { name: "Approve", exact: true }).click();
    await expect.element(card.getByText("Sent “Approve”", { exact: true })).toBeVisible();
    const failure = {
      id: "turn-item:runtime-request-delivery-failure:ask",
      type: "error",
      status: "failed",
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
    };
    await act(() =>
      test.registry.set(chat, {
        environmentId: local,
        projection: { turnItems: [failure], visibleTurnItems: [] },
      } as unknown as EnvironmentThread),
    );
    await expect
      .element(card.getByRole("alert"))
      .toHaveTextContent("Couldn’t confirm the agent got “Approve”.");
    await expect.element(card.getByText(/^Sent/)).not.toBeInTheDocument();
    await expect.element(card.getByRole("link", { name: "View" })).toBeVisible();
    const item = screen.getByRole("list", { name: "Needs me" }).getByText("Check files");
    await expect.element(item).not.toHaveStyle({ textDecorationLine: "line-through" });
  } finally {
    details.mockRestore();
  }
});

it.each(["unconfirmed", "sending"] as const)(
  "D8: an answer that was %s as its request cleared says so for a day",
  async (status) => {
    using _clock = fakeTimers();
    using test = one();
    await using screen = await render(test.home);
    await act(() =>
      writeOutcome(test.key, {
        ...described(test),
        status,
        label: "“Approve”",
        commandId: CommandId.make("before-reload"),
        payload: { type: "approval", decision: "accept" },
      }),
    );
    await test.settle();
    await screen.rerender(test.home);
    const card = screen.getByRole("article");
    await expect
      .element(card.getByRole("alert"))
      .toHaveTextContent("Couldn’t confirm the agent got “Approve”.");
    await expect
      .element(card.getByRole("link", { name: "View" }))
      .toHaveAttribute("href", "/local/Check%20files");
    expect(card.getByRole("button").all()).toHaveLength(0);
    const item = screen.getByRole("list", { name: "Needs me" }).getByText("Check files");
    await expect.element(item).not.toHaveStyle({ textDecorationLine: "line-through" });
    await expect.element(screen.getByText("Zero things are ready for you.")).toBeVisible();
    await expect.element(screen.getByText("No pending requests")).not.toBeInTheDocument();
    vi.setSystemTime(vi.getMockedSystemTime()!.valueOf() + 25 * 3_600_000);
    await act(() => vi.advanceTimersByTime(60_000));
    expect(card.query()).toBeNull();
  },
);

it("D8: an answered card clears after 15 minutes", async () => {
  using _clock = fakeTimers();
  using test = one();
  await using screen = await render(test.home);
  const receipt = screen.getByText("Sent “Approve”", { exact: true });
  await act(() =>
    writeOutcome(test.key, { ...described(test), status: "sent", label: "“Approve”" }),
  );
  await act(() => vi.advanceTimersByTime(14 * 60_000));
  expect(receipt.query()).not.toBeNull();
  await act(() => vi.advanceTimersByTime(2 * 60_000));
  expect(receipt.query()).toBeNull();
});

it("H3: an answered item leaves the count and is struck through on Home", async () => {
  using test = one();
  await using screen = await render(test.home);
  await expect.element(screen.getByText("One thing is ready for you.")).toBeVisible();
  await screen.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.element(screen.getByText("Zero things are ready for you.")).toBeVisible();
  const item = screen.getByRole("list", { name: "Needs me" }).getByText("Check files");
  await expect.element(item).toHaveStyle({ textDecorationLine: "line-through" });
  expect(screen.getByRole("list", { name: "Needs me" }).getByRole("button").all()).toHaveLength(0);
});

it("D8: a double click on Approve sends once", async () => {
  // This send never ends, and one request sends once at a time.
  using test = one(ok, "Check files slowly");
  test.state.approve.mockReturnValue(Effect.never);
  await using screen = await render(test.home);
  const approve = screen.getByRole("button", { name: "Approve", exact: true });
  await expect.element(approve).toBeEnabled();
  const button = approve.element() as HTMLButtonElement;
  await act(() => {
    button.click();
    button.click();
  });
  await expect.element(screen.getByRole("status")).toHaveTextContent("Sending…");
  expect(test.state.approve).toHaveBeenCalledTimes(1);
});

it("D8: the command ID is saved before the answer leaves", async () => {
  using test = one();
  const saved = vi.fn();
  test.state.approve.mockImplementation(() => {
    saved(readOutcome(test.key));
    return Effect.void;
  });
  await using screen = await render(test.home);
  await screen.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.element(screen.getByText("Sent “Approve”", { exact: true })).toBeVisible();
  expect(saved).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      status: "sending",
      commandId: test.state.approve.mock.calls[0]?.[0].input.commandId,
    }),
  );
});

it("D8: a reload part way through a send retries with the same command ID", async () => {
  using test = one();
  await using screen = await render(test.home);
  await act(() =>
    writeOutcome(test.key, {
      ...described(test),
      status: "sending",
      label: "“Approve”",
      commandId: CommandId.make("before-reload"),
      payload: { type: "approval", decision: "accept" },
    }),
  );
  const card = screen.getByRole("article");
  await expect.element(card.getByRole("alert")).toHaveTextContent("Couldn’t confirm the response.");
  await expect.element(card.getByRole("button", { name: "Decline", exact: true })).toBeDisabled();
  await card.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.element(card.getByText("Sent “Approve”", { exact: true })).toBeVisible();
  expect(test.state.approve.mock.calls.map(([target]) => target.input.commandId)).toEqual([
    "before-reload",
  ]);
});

it("D8: an answer the host refused is retried as a new command", async () => {
  using test = one();
  const host = receiptHost("refused");
  test.state.approve.mockImplementation(host.run);
  await using screen = await render(test.home);
  const card = screen.getByRole("article");
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await expect
    .element(card.getByRole("alert"))
    .toHaveTextContent("Couldn’t send “Approve”. The command failed.");
  await card.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.element(card.getByText("Sent “Approve”", { exact: true })).toBeVisible();
  expect(host.receipts()).toEqual(["refused", "accepted"]);
});

it("D8: an answer the host accepted but reported as failed is sent once", async () => {
  using test = one();
  const host = receiptHost("accepted");
  test.state.approve.mockImplementation(host.run);
  await using screen = await render(test.home);
  const card = screen.getByRole("article");
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.element(card.getByText("Sent “Approve”", { exact: true })).toBeVisible();
  expect(host.receipts()).toEqual(["accepted"]);
});

it("D8: an answer keeps its command ID until the host says whether it landed", async () => {
  using test = one();
  const host = receiptHost("unhandled", "unhandled", "accepted");
  test.state.approve.mockImplementation(host.run);
  await using screen = await render(test.home);
  const card = screen.getByRole("article");
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.element(card.getByRole("alert")).toHaveTextContent("Couldn’t confirm the response.");
  await card.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.element(card.getByText("Sent “Approve”", { exact: true })).toBeVisible();
  const ids = test.state.approve.mock.calls.map(([target]) => target.input.commandId);
  expect(new Set(ids).size).toBe(1);
  expect(host.receipts()).toEqual(["accepted"]);
});

it("D8: an answer that never reached the host is retried with the same command ID", async () => {
  using test = one();
  test.state.approve.mockReturnValueOnce(failed("Offline"));
  await using screen = await render(test.home);
  const card = screen.getByRole("article");
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await card.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.element(card.getByText("Sent “Approve”", { exact: true })).toBeVisible();
  expect(test.state.approve.mock.calls[1]).toEqual(test.state.approve.mock.calls[0]);
});

it("D8: a card answered elsewhere does not send", async () => {
  using test = one({
    approvals: [{ ...approval, options: [{ decision: "acceptAlways", label: "Always allow" }] }],
    userInputs: [],
  });
  await using screen = await render(test.home);
  await screen.getByRole("button", { name: "Always allow" }).click();
  await expect.element(page.getByRole("alertdialog")).toBeVisible();
  await test.pending(gone);
  await page.getByRole("alertdialog").getByRole("button", { name: "Confirm" }).click();
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Always allow" }))
    .not.toBeInTheDocument();
  expect(test.state.approve).not.toHaveBeenCalled();
});

it("D9: Snooze on an approval hides it here until the time picked, without an answer", async () => {
  using test = one();
  await using screen = await render(test.home);
  await screen.getByRole("button", { name: "Snooze" }).click();
  await page.getByRole("menuitem").first().click();
  await expect.element(screen.getByRole("article")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Show hidden (1)" })).toBeVisible();
  expect(test.state.approve).not.toHaveBeenCalled();
});

it("D9: the check mark handles a card without an answer, and Undo brings it back", async () => {
  using test = one();
  await using screen = await render(test.home);
  await screen.getByRole("button", { name: "Mark handled" }).click();
  await expect.element(screen.getByRole("article")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("list", { name: "Needs me" }).getByText("Check files"))
    .toHaveStyle({ textDecorationLine: "line-through" });
  expect(test.state.approve).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.element(screen.getByRole("article")).toBeVisible();
  await expect.element(screen.getByText("One thing is ready for you.")).toBeVisible();
});

// A reload cuts off an answer that is "sending".
it.each(["failed", "unconfirmed", "sending"] as const)(
  "D9: Undo keeps the command ID of an answer that was %s",
  async (status) => {
    using test = one();
    await using screen = await render(test.home);
    await act(() =>
      writeOutcome(test.key, {
        ...described(test),
        status,
        label: "“Approve”",
        commandId: CommandId.make("first"),
        payload: { type: "approval", decision: "accept" },
      }),
    );
    const retry = screen.getByRole("button", { name: "Retry", exact: true });
    await expect.element(retry).toBeVisible();
    const before = readOutcome(test.key);
    await screen.getByRole("button", { name: "Mark handled" }).click();
    await expect.element(screen.getByRole("article")).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect.element(retry).toBeVisible();
    expect(readOutcome(test.key)).toEqual(before);
    await retry.click();
    await expect.element(screen.getByText("Sent “Approve”", { exact: true })).toBeVisible();
    expect(test.state.approve.mock.calls.map(([target]) => target.input.commandId)).toEqual([
      "first",
    ]);
  },
);

it.each([
  ["Mark handled", false],
  ["Not relevant", false],
  ["Not relevant", true],
] as const)(
  "D9: %s leaves alone an answer another window is sending (shown here: %s)",
  async (name, shown) => {
    using test = one();
    using _other = otherWindow(test.key);
    await using screen = await render(test.home);
    const isDismissal = name === "Not relevant";
    if (isDismissal) await screen.getByRole("button", { name: "Dismiss" }).click();
    const outcomes = "t3code:workspace-request-outcomes:v1";
    const theirs = {
      ...described(test),
      status: "sending",
      at: Date.UTC(2100, 0), // never too old to keep
      label: "“Decline”",
      commandId: "theirs",
      payload: { type: "approval", decision: "decline" },
    };
    const button = screen.getByRole("button", { name, exact: true });
    const element = button.element() as HTMLButtonElement;
    window.localStorage.setItem(outcomes, JSON.stringify({ [test.key]: theirs }));
    const hear = () =>
      act(() => window.dispatchEvent(new StorageEvent("storage", { key: outcomes })));
    if (shown) {
      await hear();
      await expect.element(screen.getByText("Sending…")).toBeVisible();
    }
    // At once, before this window looks at what is stored.
    await act(() => element.click());
    if (isDismissal) await expect.element(button).not.toBeInTheDocument();
    await hear();
    await expect.element(screen.getByText("Sending…")).toBeVisible();
    expect(readOutcome(test.key)).toEqual(theirs);
    expect(readDecisionHistory(window.localStorage)).toEqual([]);
    expect(page.getByRole("button", { name: "Undo" }).query()).toBeNull();
  },
);

it("D10: Dismiss offers the four reasons", async () => {
  using test = one();
  await using screen = await render(test.home);
  await screen.getByRole("button", { name: "Dismiss" }).click();
  for (const name of ["Already handled", "Stale suggestion", "Not relevant", "Wrong context"]) {
    await expect.element(screen.getByRole("button", { name, exact: true })).toBeVisible();
  }
});

it("D11: a dismissed card keeps its reason and note, and D12: hands them to the feed", async () => {
  using test = one();
  using env = stubFeedback();
  await using screen = await render(test.home);
  await screen.getByRole("button", { name: "Dismiss" }).click();
  await screen.getByRole("textbox", { name: "Optional note" }).fill("  Ran it myself.  ");
  await screen.getByRole("button", { name: "Already handled" }).click();
  await expect.element(screen.getByRole("article")).not.toBeInTheDocument();
  const cardId = JSON.stringify(["local", "local", test.thread.id, "ask"]);
  expect(readDecisionHistory(window.localStorage)).toEqual([
    {
      type: "dismissed",
      eventId: expect.any(String),
      cardId,
      scope: { environmentId: "local", projectId: "local", threadId: test.thread.id },
      kind: "decision",
      identities: [cardId],
      reason: "already-handled",
      note: "Ran it myself.",
      at: expect.any(Number),
    },
  ]);
  await vi.waitFor(() =>
    expect(env.posted()).toMatchObject([
      {
        version: 1,
        type: "dismissed",
        cardId,
        reason: "already-handled",
        note: "Ran it myself.",
      },
    ]),
  );
});

it("D12: a dismissal names the machine and project of its chat, not those of its Space", async () => {
  const repositoryIdentity = {
    canonicalKey: "github.com/example/app",
    rootPath: "/workspace/app",
    locator: {
      source: "git-remote" as const,
      remoteName: "origin",
      remoteUrl: "https://github.com/example/app.git",
    },
  };
  const here = { ...project("here", local, "App"), repositoryIdentity };
  const there = { ...project("there", remote, "App"), repositoryIdentity };
  const thread = shell("Remote chat", there, { pendingRuntimeRequest: summary("ask", "command") });
  using test = one(ok, "Check files", [[thread], [here, there]]);
  await using screen = await render(test.home);
  await screen.getByRole("button", { name: "Dismiss" }).click();
  await screen.getByRole("button", { name: "Not relevant" }).click();
  await expect.element(screen.getByRole("article")).not.toBeInTheDocument();
  expect(readDecisionHistory(window.localStorage)).toMatchObject([
    {
      cardId: JSON.stringify(["remote", "there", thread.id, "ask"]),
      scope: { environmentId: "remote", projectId: "there", threadId: thread.id },
    },
  ]);
});

it("D11: Show hidden brings back what it counts and keeps every other saved reason", async () => {
  using test = one();
  await using screen = await render(test.home);
  const gone = {
    type: "dismissed",
    eventId: "gone",
    cardId: "a request that ended",
    scope: { environmentId: "local", projectId: "local", threadId: "ended" },
    kind: "decision",
    identities: ["a request that ended"],
    reason: "not-relevant",
    note: "Keep me",
    at: Date.UTC(2100, 0), // never too old to keep
  } as const;
  persistDecisionDisposition(window.localStorage, gone);
  await screen.getByRole("button", { name: "Dismiss" }).click();
  await screen.getByRole("button", { name: "Not relevant" }).click();
  await screen.getByRole("button", { name: "Show hidden (1)" }).click();
  await expect.element(screen.getByRole("article")).toBeVisible();
  expect(readDecisionHistory(window.localStorage)).toEqual([gone]);
});

it("D10: dismissing a question never answers it, and Undo takes the reason back", async () => {
  using test = one(ask);
  using env = stubFeedback();
  await using screen = await render(test.home);
  await screen.getByRole("button", { name: "Dismiss" }).click();
  await screen.getByRole("button", { name: "Not relevant" }).click();
  await expect.element(screen.getByRole("article")).not.toBeInTheDocument();
  expect(test.state.answer).not.toHaveBeenCalled();
  expect(test.state.dismissOnHost).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.element(screen.getByRole("article")).toBeVisible();
  expect(readDecisionHistory(window.localStorage)).toEqual([]);
  await vi.waitFor(() =>
    expect(env.posted().map(({ type }) => type)).toEqual(["dismissed", "restored"]),
  );
});

function described({ thread }: ReturnType<typeof one>) {
  return {
    ref: { environmentId: local, threadId: thread.id },
    project: { environmentId: local, projectId: thread.projectId },
    title: thread.title,
    kind: "approval",
    since: fixtureTime,
  } as const;
}

/** A feed that takes feedback, and what it was sent. */
function stubFeedback() {
  vi.stubEnv("VITE_WORKSPACE_DECISION_FEEDBACK_PATH", "/v1/feedback");
  const posted: { readonly type: string }[] = [];
  const post = vi.spyOn(window, "fetch").mockImplementation(async (url, init) => {
    if (!String(url).endsWith("/v1/feedback")) return new Response(null, { status: 404 });
    posted.push(JSON.parse(String(init?.body)));
    return new Response(null, { status: 204 });
  });
  return {
    posted: () => posted,
    [Symbol.dispose]() {
      post.mockRestore();
      vi.unstubAllEnvs();
    },
  };
}
