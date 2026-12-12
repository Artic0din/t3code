import { receiptHost, setup } from "./workspaceDashboard.browser-fixtures";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { local, project, shell } from "./fixtures.test-support";

const { ToastProvider, toastManager } = await import("../components/ui/toast");
const { SharedTooltipProvider } = await import("../components/ui/shared-tooltip");
const { WorkspaceHomeRoute } = await import("./WorkspaceOutlet");
const { WorkspaceDecisionsProvider } = await import("./WorkspaceDecisions");
const { persistDecisionDisposition, readDecisionHistory } = await import("./decisionQueue/history");
const { writePendingSend } = await import("./decisionQueue/pendingSend");

class LostAnswer extends Schema.TaggedError<LostAnswer, { readonly brand: unique symbol }>()(
  "LostAnswer",
  { message: Schema.String },
) {}

/** Home with one suggestion from the decision feed. */
function home(candidate: Record<string, unknown> = {}, reserve = true, settled = false) {
  const own = project("local");
  const thread = shell("Cover design", own, settled ? { settledOverride: "settled" } : {});
  const fixture = setup([thread], [own]);
  vi.stubEnv("VITE_WORKSPACE_DECISIONS_PATH", "/v1/decisions");
  vi.stubEnv("VITE_WORKSPACE_DECISION_FEEDBACK_PATH", "/v1/feedback");
  const json = { headers: { "content-type": "application/json" } };
  const scope = { environmentId: local, projectId: own.id, threadId: thread.id };
  const posted: unknown[] = [];
  const askedAt = Date.UTC(2026, 0);
  let reserved: string | undefined;
  const feed = vi.spyOn(window, "fetch").mockImplementation(async (url, init) => {
    const { pathname } = new URL(String(url), window.location.origin);
    if (pathname === "/v1/decisions/reserve" && reserve) {
      const data = JSON.parse(String(init?.body));
      if (!reserved || data.refused === reserved) reserved = data.requestId;
      return Response.json({ version: 1, requestId: reserved });
    }
    if (pathname === "/v1/feedback") {
      posted.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ version: 1, result: "created" }), json);
    }
    if (pathname !== "/v1/decisions") return new Response(null, { status: 404 });
    const ask = {
      id: "cover",
      scope,
      source: "agent",
      kind: "decision",
      owner: "agent",
      title: "Which cover?",
      options: [{ label: "Short", instruction: "Use the short cover." }],
      askedAt,
      updatedAt: askedAt,
      ...candidate,
    };
    return new Response(JSON.stringify({ version: 1, candidates: [ask] }), json);
  });
  return {
    ...fixture,
    posted,
    cardId: JSON.stringify([...Object.values(scope), "cover"]),
    thread,
    page: (
      <RegistryContext.Provider value={fixture.registry}>
        <ToastProvider timeout={0}>
          <SharedTooltipProvider>
            <WorkspaceDecisionsProvider>
              <WorkspaceHomeRoute hosted={false} />
            </WorkspaceDecisionsProvider>
          </SharedTooltipProvider>
        </ToastProvider>
      </RegistryContext.Provider>
    ),
    [Symbol.dispose]() {
      toastManager.close();
      feed.mockRestore();
      vi.unstubAllEnvs();
      fixture.detailSubscription.mockRestore();
    },
  };
}

it("D22: an answer is confirmed before a turn starts, and D8: then shows Sent, the time and View", async () => {
  using test = home();
  await using screen = await render(test.page);
  const card = screen.getByRole("article", { name: "Which cover?" });
  await card.getByRole("button", { name: "Short" }).click();
  await expect.element(card.getByText("Use the short cover.")).toBeVisible();
  expect(test.state.reply).not.toHaveBeenCalled();
  await card.getByRole("button", { name: "Confirm and send" }).click();
  await expect.element(card.getByRole("status")).toHaveTextContent("Sent to Cover design");
  await expect.element(card.getByText(/^\d{1,2}:\d\d/)).toBeVisible();
  await expect
    .element(card.getByRole("link", { name: "View" }))
    .toHaveAttribute("href", "/local/Cover%20design");
  expect(test.state.reply).toHaveBeenCalledExactlyOnceWith({
    environmentId: local,
    input: expect.objectContaining({
      threadId: test.thread.id,
      message: expect.objectContaining({ text: "Use the short cover." }),
      dispatchMode: "queue",
    }),
  });
  const { commandId, message } = test.state.reply.mock.calls[0]![0].input;
  expect(message.messageId).toBe(commandId);
});

it("H3: a suggestion you answered leaves the count and is struck through", async () => {
  using test = home();
  await using screen = await render(test.page);
  await expect.element(screen.getByText("One thing is ready for you.")).toBeVisible();
  const card = screen.getByRole("article", { name: "Which cover?" });
  await card.getByRole("button", { name: "Short" }).click();
  await card.getByRole("button", { name: "Confirm and send" }).click();
  await expect.element(screen.getByText("Zero things are ready for you.")).toBeVisible();
  await expect
    .element(screen.getByRole("list", { name: "Needs me" }).getByText("Which cover?"))
    .toHaveStyle({ textDecorationLine: "line-through" });
});

it("D8: a suggestion whose message the host refused is sent again as a new command", async () => {
  using test = home();
  const host = receiptHost("refused");
  test.state.reply.mockImplementation(host.run);
  await using screen = await render(test.page);
  const card = screen.getByRole("article", { name: "Which cover?" });
  await card.getByRole("button", { name: "Short" }).click();
  const send = card.getByRole("button", { name: "Confirm and send" });
  await send.click();
  await expect.element(card.getByRole("alert")).toHaveTextContent("Couldn’t send message");
  await send.click();
  await expect.element(card.getByRole("status")).toHaveTextContent("Sent to Cover design");
  expect(host.receipts()).toEqual(["refused", "accepted"]);
});

it("D8: a suggestion whose message the host accepted but reported as failed is one message", async () => {
  using test = home();
  const host = receiptHost("accepted");
  test.state.reply.mockImplementation(host.run);
  await using screen = await render(test.page);
  const card = screen.getByRole("article", { name: "Which cover?" });
  await card.getByRole("button", { name: "Short" }).click();
  await card.getByRole("button", { name: "Confirm and send" }).click();
  await expect.element(card.getByRole("status")).toHaveTextContent("Sent to Cover design");
  expect(host.receipts()).toEqual(["accepted"]);
});

it("D8: a suggestion's message keeps its ID until the host says whether it landed", async () => {
  using test = home();
  const host = receiptHost("unhandled", "unhandled", "accepted");
  test.state.reply.mockImplementation(host.run);
  await using screen = await render(test.page);
  const card = screen.getByRole("article", { name: "Which cover?" });
  await card.getByRole("button", { name: "Short" }).click();
  const send = card.getByRole("button", { name: "Confirm and send" });
  await send.click();
  await expect.element(card.getByRole("alert")).toHaveTextContent("Couldn’t send message");
  await send.click();
  await expect.element(card.getByRole("status")).toHaveTextContent("Sent to Cover design");
  const ids = test.state.reply.mock.calls.map(([target]) => target.input.commandId);
  expect(new Set(ids).size).toBe(1);
  expect(host.receipts()).toEqual(["accepted"]);
});

it("D8: a reply the host accepted but never acknowledged is one message after a reload and retry", async () => {
  using test = home();
  const messages = new Map<string, string>();
  // Like the server, this host ignores a command it has seen.
  test.state.reply.mockImplementation(({ input }) => {
    if (!messages.has(input.commandId)) messages.set(input.commandId, input.message.text);
    return test.state.reply.mock.calls.length === 1
      ? Effect.fail(new LostAnswer({ message: "The connection closed." }))
      : Effect.void;
  });
  await using screen = await render(test.page);
  const card = screen.getByRole("article", { name: "Which cover?" });
  await card.getByRole("button", { name: "Other…" }).click();
  await card.getByRole("textbox", { name: "Reply" }).fill("Use the tall cover.");
  await card.getByRole("button", { name: "Review reply" }).click();
  await card.getByRole("button", { name: "Confirm and send" }).click();
  await expect.element(card.getByRole("alert")).toHaveTextContent("Couldn’t send message");
  await screen.unmount();

  await using reloaded = await render(test.page);
  const again = reloaded.getByRole("article", { name: "Which cover?" });
  await expect
    .element(again.getByRole("alert"))
    .toHaveTextContent("Couldn’t confirm the reply was sent.");
  await again.getByRole("button", { name: "Confirm and send" }).click();
  await expect.element(again.getByRole("status")).toHaveTextContent("Sent to Cover design");
  expect(test.state.reply).toHaveBeenCalledTimes(2);
  expect([...messages.values()]).toEqual(["Use the tall cover."]);
});

it("D8: an unsent reply outlasts its suggestion, until it is discarded", async () => {
  const changes: Record<string, unknown> = {};
  using test = home(changes);
  test.state.reply.mockReturnValue(Effect.fail(new LostAnswer({ message: "Closed." })));
  await using screen = await render(test.page);
  const card = screen.getByRole("article", { name: "Which cover?" });
  await card.getByRole("button", { name: "Other…" }).click();
  await card.getByRole("textbox", { name: "Reply" }).fill("Use the tall cover.");
  await card.getByRole("button", { name: "Review reply" }).click();
  await card.getByRole("button", { name: "Confirm and send" }).click();
  await expect.element(card.getByRole("alert")).toHaveTextContent("Couldn’t send message");
  await screen.unmount();

  changes.resolvedAt = Date.UTC(2100, 0);
  await using reloaded = await render(test.page);
  const unsent = reloaded.getByRole("article", { name: "Cover design" });
  await expect.element(unsent.getByText("Use the tall cover.")).toBeVisible();
  await expect
    .element(unsent.getByRole("link", { name: "Open chat" }))
    .toHaveAttribute("href", "/local/Cover%20design");
  await expect.element(card).not.toBeInTheDocument();
  await expect.element(reloaded.getByText("No pending requests")).not.toBeInTheDocument();
  await unsent.getByRole("button", { name: "Discard reply" }).click();
  await expect.element(reloaded.getByText("No pending requests")).toBeVisible();
});

it("D8: an unsent reply shows when the feed can't be read", async () => {
  using test = home();
  vi.mocked(window.fetch).mockImplementation(async () => new Response(null, { status: 404 }));
  writePendingSend(test.cardId, {
    clientRequestId: "reply",
    text: "Use the tall cover.",
    scope: { environmentId: local, projectId: "local", threadId: test.thread.id },
  });
  await using screen = await render(test.page);
  const unsent = screen.getByRole("article", { name: "Cover design" });
  await expect.element(unsent.getByText("Use the tall cover.")).toBeVisible();
  await expect.element(screen.getByText("No pending requests")).not.toBeInTheDocument();
});

it("D10: a suggestion dismissed with a reason and D11: a note can be undone", async () => {
  using test = home();
  await using screen = await render(test.page);
  const card = screen.getByRole("article", { name: "Which cover?" });
  await card.getByRole("button", { name: "Dismiss" }).click();
  await card.getByRole("radio", { name: "Stale suggestion" }).click();
  await card.getByRole("textbox", { name: "Note (optional)" }).fill("Chosen last week");
  await card.getByRole("button", { name: "Dismiss decision" }).click();
  await expect.element(card).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("list", { name: "Needs me" }).getByText("Which cover?"))
    .toHaveStyle({ textDecorationLine: "line-through" });
  expect(readDecisionHistory(window.localStorage)).toMatchObject([
    { type: "dismissed", reason: "stale-suggestion", note: "Chosen last week" },
  ]);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.element(card).toBeVisible();
  await expect.element(screen.getByText("One thing is ready for you.")).toBeVisible();
  expect(readDecisionHistory(window.localStorage)).toEqual([]);
  // D12: the feed hears both.
  await vi.waitFor(() =>
    expect(test.posted).toMatchObject([
      { type: "dismissed", reason: "stale-suggestion", cardId: test.cardId },
      { type: "restored", cardId: test.cardId },
    ]),
  );
  expect(test.state.reply).not.toHaveBeenCalled();
});

it("D11: Show hidden brings back a suggestion and keeps the reason saved for a request", async () => {
  using test = home();
  await using screen = await render(test.page);
  const gone = {
    type: "dismissed",
    eventId: "gone",
    cardId: "a request that ended",
    scope: { environmentId: "local", projectId: "local", threadId: "ended" },
    kind: "decision",
    identities: ["a request that ended"],
    reason: "not-relevant",
    at: Date.UTC(2100, 0), // never too old to keep
  } as const;
  persistDecisionDisposition(window.localStorage, gone);
  const card = screen.getByRole("article", { name: "Which cover?" });
  await card.getByRole("button", { name: "Mark handled" }).click();
  await card.getByRole("button", { name: "Confirm handled" }).click();
  await screen.getByRole("button", { name: "Show hidden (1)" }).click();
  await expect.element(card).toBeVisible();
  expect(readDecisionHistory(window.localStorage)).toEqual([gone]);
  await vi.waitFor(() =>
    expect(test.posted).toMatchObject([
      { type: "handled", cardId: test.cardId },
      { type: "restored", cardId: test.cardId },
    ]),
  );
});

it("D23: handling a personal suggestion starts no turn and can be undone", async () => {
  using test = home({ owner: "personal", kind: "personal-action", options: [] });
  await using screen = await render(test.page);
  const card = screen.getByRole("article", { name: "Which cover?" });
  await expect.element(card.getByRole("button", { name: "Reply" })).not.toBeInTheDocument();
  await card.getByRole("button", { name: "Mark handled" }).click();
  await card.getByRole("button", { name: "Confirm handled" }).click();
  await expect.element(card).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.element(card).toBeVisible();
  expect(test.state.reply).not.toHaveBeenCalled();
});

it("never dispatches when the server cannot reserve the reply", async () => {
  using test = home({}, false);
  await using screen = await render(test.page);
  const card = screen.getByRole("article", { name: "Which cover?" });
  await card.getByRole("button", { name: "Short" }).click();
  await card.getByRole("button", { name: "Confirm and send" }).click();
  await expect.element(card.getByRole("alert")).toBeVisible();
  expect(test.state.reply).not.toHaveBeenCalled();
});
it("keeps a lost acknowledgement visible when its thread settles", async () => {
  using test = home({}, true, true);
  writePendingSend(test.cardId, {
    clientRequestId: "uncertain",
    text: "Use the tall cover.",
    scope: { environmentId: local, projectId: "local", threadId: test.thread.id },
  });
  try {
    await using screen = await render(test.page);
    const unsent = screen.getByRole("article", { name: "Cover design" });
    await expect.element(unsent.getByText("Use the tall cover.")).toBeVisible();
    await expect.element(unsent.getByRole("link", { name: "Open chat" })).toBeVisible();
    await expect.element(screen.getByText("Which cover?")).not.toBeInTheDocument();
    expect(test.state.reply).not.toHaveBeenCalled();
  } finally {
    writePendingSend(test.cardId, null);
  }
});

it("removes feed questions for settled threads", async () => {
  using test = home({}, true, true);
  await using screen = await render(test.page);
  await expect.element(screen.getByText("No pending requests")).toBeVisible();
  await expect.element(screen.getByText("Which cover?")).not.toBeInTheDocument();
});
it("keeps one command after an accepted send times out and another device retries", async () => {
  using test = home();
  test.state.reply
    .mockReturnValueOnce(Effect.fail(new LostAnswer({ message: "timeout" })))
    .mockReturnValueOnce(Effect.void);
  for (const first of [true, false]) {
    window.localStorage.removeItem("t3code:workspace-decision-sends:v1");
    await using screen = await render(test.page);
    const card = screen.getByRole("article", { name: "Which cover?" });
    await card.getByRole("button", { name: "Short" }).click();
    await card.getByRole("button", { name: "Confirm and send" }).click();
    await expect.element(card.getByRole(first ? "alert" : "status")).toBeVisible();
  }
  expect(test.state.reply).toHaveBeenCalledTimes(2);
  expect(new Set(test.state.reply.mock.calls.map(([r]) => r.input.commandId)).size).toBe(1);
});

it("does not report an empty inbox while the private feed is unavailable", async () => {
  using test = home();
  vi.mocked(window.fetch).mockImplementation(async () => new Response(null, { status: 503 }));
  await using screen = await render(test.page);
  await expect.element(screen.getByText("Decisions may be out of date.")).toBeVisible();
  await expect.element(screen.getByText("No pending requests")).not.toBeInTheDocument();
});
