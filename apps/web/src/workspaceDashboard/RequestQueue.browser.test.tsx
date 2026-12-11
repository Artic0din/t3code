import { setup } from "./workspaceDashboard.browser-fixtures";
import type {
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import * as Schema from "effect/Schema";
import {
  fixtureTime,
  backgroundWait,
  local,
  project,
  remote,
  shell,
  summary,
} from "./fixtures.test-support";

import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@t3tools/client-runtime/state/threads";

import { threadKey } from "@t3tools/client-runtime/state/entities";
import { RuntimeRequestId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { RegistryContext } from "@effect/atom-react";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";

const { WorkspaceHomeRoute } = await import("./WorkspaceOutlet");
const { WorkspaceSpace } = await import("./WorkspaceSpace");

class RequestFixtureError extends Schema.TaggedError<
  RequestFixtureError,
  { readonly brand: unique symbol }
>()("RequestFixtureError", { message: Schema.String }) {}

function approval(id: string, options: Partial<ThreadPendingApproval> = {}): ThreadPendingApproval {
  return {
    requestId: RuntimeRequestId.make(id),
    requestKind: "command",
    createdAt: fixtureTime,
    detail: "Run the type check",
    responseCapability: "live",
    ...options,
  };
}

const question: ThreadPendingUserInput = {
  requestId: RuntimeRequestId.make("ask"),
  createdAt: fixtureTime,
  responseCapability: "live",
  dismissible: false,
  questions: [
    {
      id: "editor",
      header: "Editor",
      question: "Which editor should open?",
      multiSelect: false,
      allowCustomAnswer: false,
      options: [{ label: "Zed", value: "zed", description: "Zed" }],
    },
    {
      id: "path",
      header: "Path",
      question: "Where should it open?",
      multiSelect: false,
      allowCustomAnswer: true,
      options: [{ label: "Project root", description: "Open the project root" }],
    },
  ],
};

it("lists every request but only subscribes to the three it can answer in a 50-thread workspace", async () => {
  const own = project("local");
  const other = project("remote", remote);
  const command = shell("Inspect permission", own, {
    pendingRuntimeRequest: summary("approve", "command"),
  });
  const sameId = shell("Pick editor", other, {
    id: command.id,
    pendingRuntimeRequest: summary("ask", "user_input"),
  });
  const file = shell("Review edit", other, {
    pendingRuntimeRequest: summary("file", "file-change"),
  });
  const { detail, registry, subscribed, detailSubscription, state } = setup(
    [
      command,
      sameId,
      file,
      backgroundWait(own),
      shell("Reconnect account", own, {
        pendingRuntimeRequest: summary("refresh", "auth_refresh"),
      }),
      shell("Provide secret", other, {
        pendingRuntimeRequest: summary("secret", "user_input", { userOnly: true }),
      }),
      ...Array.from({ length: 44 }, (_, index) => shell("Ordinary chat " + index, own)),
    ],
    [own, other],
  );
  using _detail = detailSubscription;
  const commandRef = { environmentId: local, threadId: command.id };
  const sameRef = { environmentId: remote, threadId: sameId.id };
  const fileRef = { environmentId: remote, threadId: file.id };
  registry.set(detail(commandRef), { approvals: [approval("approve")], userInputs: [] });
  registry.set(detail(sameRef), { approvals: [], userInputs: [question] });
  registry.set(detail(fileRef), { approvals: [approval("file")], userInputs: [] });

  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceHomeRoute hosted={false} />
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByText("Five things are ready for you.")).toBeVisible();
  expect([...subscribed].toSorted()).toEqual(
    [commandRef, sameRef, fileRef].map(threadKey).toSorted(),
  );
  expect(screen.getByRole("article").all()).toHaveLength(5);
  await expect
    .element(screen.getByRole("button", { name: "Approve", exact: true }).first())
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Zed" })).toBeVisible();
  expect(state.openDraft).not.toHaveBeenCalled();
  state.openDraft.mockResolvedValueOnce(null);
  const composer = screen.getByRole("textbox", { name: "Ask Friday anything…" });
  await composer.fill("Review the notes");
  await screen.getByRole("button", { name: "Open Friday draft" }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Couldn’t start a new thread");
  await expect.element(composer).toHaveValue("Review the notes");
  await screen.getByRole("button", { name: "Open Friday draft" }).click();
  expect(state.openDraft).toHaveBeenCalledWith(
    { environmentId: own.environmentId, projectId: own.id },
    { prompt: "Review the notes" },
  );
});

it("keeps a failed approval actionable and focuses only the current request on the same thread", async () => {
  const own = project("local");
  const ref = { environmentId: local, projectId: own.id };
  const thread = shell("Review command", own, {
    pendingRuntimeRequest: summary("specific", "command"),
  });
  const threadRef = { environmentId: local, threadId: thread.id };
  const { registry, detail, detailSubscription, state } = setup([thread], [own]);
  using _detail = detailSubscription;
  const atom = detail(threadRef);
  registry.set(atom, {
    approvals: [
      approval("specific", {
        reason: "Validates the reminder scheduler against a fixed clock.",
        options: [
          { decision: "accept", label: "Run once" },
          { decision: "decline", label: "Do not run" },
        ],
      }),
      approval("fallback"),
    ],
    userInputs: [],
  });
  state.approve.mockReturnValueOnce(
    Effect.fail(new RequestFixtureError({ message: "Approval refused" })),
  );
  const view = () => (
    <RegistryContext.Provider value={registry}>
      <WorkspaceSpace projectRef={ref} />
    </RegistryContext.Provider>
  );
  await using screen = await render(view());
  await expect
    .element(screen.getByText("Validates the reminder scheduler against a fixed clock."))
    .toBeVisible();
  const once = screen.getByRole("button", { name: "Run once" });
  await expect.element(screen.getByRole("button", { name: "Do not run" })).toBeVisible();
  expect(screen.getByRole("button", { name: "More approval options" }).all()).toHaveLength(0);
  await once.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Couldn’t send “Run once”. Approval refused");
  await once.click();
  await expect.element(screen.getByText("Sent “Run once”", { exact: true })).toBeVisible();
  const card = screen.getByRole("article");
  expect(card.all()).toHaveLength(1);
  const firstAnchor = card.element().id;
  await act(() => screen.router!.navigate({ hash: firstAnchor }));
  await expect.element(card).toHaveFocus();
  expect(state.approve).toHaveBeenCalledWith({
    environmentId: local,
    input: expect.objectContaining({
      threadId: thread.id,
      requestId: "specific",
      decision: "accept",
    }),
  });

  await act(() => registry.set(atom, { approvals: [approval("fallback")], userInputs: [] }));
  await expect.element(screen.getByText("Sent “Run once”", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Approve", exact: true }))
    .not.toBeInTheDocument();
  state.threads = [
    {
      ...thread,
      source: { ...thread.source, pendingRuntimeRequest: summary("fallback", "command") },
    },
  ];
  await screen.rerender(view());
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeEnabled();
  const next = screen.getByRole("article").filter({ hasText: "needs your ok" });
  const secondAnchor = next.element().id;
  expect(secondAnchor).not.toBe(firstAnchor);
  await expect.element(next).not.toHaveFocus();
  await act(() => screen.router!.navigate({ hash: secondAnchor }));
  await expect.element(next).toHaveFocus();
  await expect.element(next.getByRole("status")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Always allow this session" }).all()).toHaveLength(0);
});

it("submits provider option values and custom text together, then leaves a non-resumable question in chat", async () => {
  const own = project("local");
  const ref = { environmentId: local, projectId: own.id };
  const pending = shell("Choose an editor", own, {
    pendingRuntimeRequest: summary("ask", "user_input"),
  });
  const closed = shell("Old question", own, {
    pendingRuntimeRequest: summary("closed", "user_input"),
  });
  const { registry, detail, detailSubscription, state } = setup([pending, closed], [own]);
  using _detail = detailSubscription;
  registry.set(detail({ environmentId: local, threadId: pending.id }), {
    approvals: [],
    userInputs: [question],
  });
  registry.set(detail({ environmentId: local, threadId: closed.id }), {
    approvals: [],
    userInputs: [
      {
        ...question,
        requestId: RuntimeRequestId.make("closed"),
        responseCapability: "not_resumable",
      },
    ],
  });
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceSpace projectRef={ref} />
    </RegistryContext.Provider>,
  );
  const old = screen.getByRole("article").filter({ hasText: "Old question" });
  await expect
    .element(old.getByRole("link", { name: "Open chat" }))
    .toHaveAttribute("href", "/local/Old%20question");
  expect(old.getByRole("button", { name: "Send" }).all()).toHaveLength(0);
  expect(screen.getByText("Zed", { exact: true }).all()).toHaveLength(1);
  await screen.getByRole("button", { name: "Zed" }).click();
  await screen.getByRole("button", { name: "Next" }).click();
  await screen.getByRole("button", { name: "Other…" }).click();
  await screen.getByRole("textbox", { name: "Your answer" }).fill("  ./src  ");
  await screen.getByRole("button", { name: "Send", exact: true }).click();
  await expect.element(screen.getByText("Sent “Zed, ./src”", { exact: true })).toBeVisible();
  await vi.waitFor(() => expect(state.answer).toHaveBeenCalled());
  expect(state.answer).toHaveBeenCalledExactlyOnceWith({
    environmentId: local,
    input: {
      threadId: pending.id,
      requestId: "ask",
      answers: { editor: "zed", path: "./src" },
      commandId: expect.any(String),
    },
  });
});

it("shows detail loading and errors, retries the stream, then enables the real request", async () => {
  const own = project("local");
  const thread = shell("Review after syncing", own, {
    pendingRuntimeRequest: summary("review", "command"),
  });
  const ref = { environmentId: local, threadId: thread.id };
  const { registry, detail, detailSubscription, state } = setup([thread], [own]);
  using _detail = detailSubscription;
  const stream = Atom.make<AsyncResult.AsyncResult<EnvironmentThreadState, Error>>(
    AsyncResult.success(EMPTY_ENVIRONMENT_THREAD_STATE),
  );
  state.detailStream.mockReturnValue(stream);
  using refresh = vi.spyOn(registry, "refresh");

  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceHomeRoute hosted={false} />
    </RegistryContext.Provider>,
  );
  const card = screen.getByRole("article");
  await expect.element(card.getByRole("status")).toHaveTextContent("Loading…");
  await expect.element(card.getByRole("link", { name: "Open chat" })).toBeVisible();
  await expect
    .element(card.getByRole("button", { name: "Approve", exact: true }))
    .not.toBeInTheDocument();
  await act(() =>
    registry.set(
      stream,
      AsyncResult.success({
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        error: Option.some("The thread stream failed"),
      }),
    ),
  );
  await expect.element(card.getByRole("alert")).toHaveTextContent("Could not load this thread");
  await act(() =>
    registry.set(stream, AsyncResult.failure(Cause.fail(new Error("Stream setup failed")))),
  );
  await expect.element(card.getByRole("alert")).toHaveTextContent("Could not load this thread");
  await card.getByRole("button", { name: "Retry", exact: true }).click();
  expect(refresh).toHaveBeenCalledWith(stream);
  await expect.element(card.getByRole("status")).toHaveTextContent("Loading…");

  await act(() => {
    registry.set(
      stream,
      AsyncResult.success({ ...EMPTY_ENVIRONMENT_THREAD_STATE, status: "live" }),
    );
    registry.set(detail(ref), { approvals: [], userInputs: [] });
  });
  await expect
    .element(card.getByRole("alert"))
    .toHaveTextContent("This request is no longer available.");
  await expect.element(card.getByRole("status")).not.toBeInTheDocument();

  await act(() => registry.set(detail(ref), { approvals: [approval("review")], userInputs: [] }));
  await expect.element(card.getByRole("button", { name: "Approve", exact: true })).toBeEnabled();
  await expect.element(card.getByRole("alert")).not.toBeInTheDocument();
});

it("recovers from a stalled approval using the same command identity and choice", async () => {
  const own = project("local");
  const thread = shell("Approve after a stall", own, {
    pendingRuntimeRequest: summary("review", "command"),
  });
  const { registry, detail, detailSubscription, state } = setup([thread], [own]);
  using _detail = detailSubscription;
  registry.set(detail({ environmentId: local, threadId: thread.id }), {
    approvals: [approval("review")],
    userInputs: [],
  });
  const deadline = new AbortController();
  using timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  state.approve
    .mockReturnValueOnce(Effect.never)
    .mockReturnValueOnce(Effect.fail(new RequestFixtureError({ message: "Host is disconnected" })));

  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceHomeRoute hosted={false} />
    </RegistryContext.Provider>,
  );
  const card = screen.getByRole("article");
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.element(card.getByRole("status")).toHaveTextContent("Sending…");
  expect(timeout).toHaveBeenCalledWith(15_000);
  await act(() => deadline.abort());
  await expect.element(card.getByRole("alert")).toHaveTextContent("Couldn’t confirm the response.");
  await expect.element(card.getByRole("button", { name: "Decline", exact: true })).toBeDisabled();
  const retry = card.getByRole("button", { name: "Retry", exact: true });
  await retry.click();
  await vi.waitFor(() => expect(state.approve).toHaveBeenCalledTimes(2));
  await expect.element(card.getByRole("alert")).toHaveTextContent("Couldn’t confirm the response.");
  await retry.click();

  await vi.waitFor(() => expect(state.approve).toHaveBeenCalledTimes(3));
  expect(state.approve.mock.calls[1]?.[0]).toEqual(state.approve.mock.calls[0]?.[0]);
  expect(state.approve.mock.calls[2]?.[0]).toEqual(state.approve.mock.calls[0]?.[0]);
  expect(state.approve.mock.calls[0]?.[0]).toEqual({
    environmentId: local,
    input: {
      threadId: thread.id,
      requestId: "review",
      commandId: expect.any(String),
      decision: "accept",
    },
  });
  await expect.element(card.getByText("Sent “Approve”", { exact: true })).toBeVisible();
  expect(timeout).toHaveBeenCalledTimes(3);
});

it("can send an empty response for an optional fixed choice", async () => {
  const own = project("local");
  const pending = shell("Choose an editor or skip", own, {
    pendingRuntimeRequest: summary("ask", "user_input"),
  });
  const { registry, detail, detailSubscription, state } = setup([pending], [own]);
  using _detail = detailSubscription;
  registry.set(detail({ environmentId: local, threadId: pending.id }), {
    approvals: [],
    userInputs: [{ ...question, questions: [{ ...question.questions[0]!, required: false }] }],
  });
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceHomeRoute hosted={false} />
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByRole("button", { name: "Zed" })).toBeEnabled();
  await screen.getByRole("button", { name: "Send", exact: true }).click();
  await vi.waitFor(() => expect(state.answer).toHaveBeenCalled());
  expect(state.answer).toHaveBeenCalledExactlyOnceWith({
    environmentId: local,
    input: { threadId: pending.id, requestId: "ask", commandId: expect.any(String), answers: {} },
  });
});

it("hands off a single supported choice in one tap", async () => {
  const own = project("local");
  const pending = shell("Choose an editor", own, {
    pendingRuntimeRequest: summary("ask", "user_input"),
  });
  const { registry, detail, detailSubscription, state } = setup([pending], [own]);
  using _detail = detailSubscription;
  registry.set(detail({ environmentId: local, threadId: pending.id }), {
    approvals: [],
    userInputs: [{ ...question, questions: question.questions.slice(0, 1) }],
  });
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceHomeRoute hosted={false} />
    </RegistryContext.Provider>,
  );
  await screen.getByRole("button", { name: "Zed" }).click();
  await vi.waitFor(() => expect(state.answer).toHaveBeenCalled());
  expect(state.answer).toHaveBeenCalledExactlyOnceWith({
    environmentId: local,
    input: {
      threadId: pending.id,
      requestId: "ask",
      answers: { editor: "zed" },
      commandId: expect.any(String),
    },
  });
  expect(screen.getByRole("button", { name: "Send", exact: true }).all()).toHaveLength(0);
});
