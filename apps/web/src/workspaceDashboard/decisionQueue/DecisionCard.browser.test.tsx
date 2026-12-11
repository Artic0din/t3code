import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render, type Screen } from "../../../test/render";
import { SharedTooltipProvider } from "../../components/ui/shared-tooltip";
import { DecisionCard } from "./DecisionCard";
import { DecisionFeedTrouble } from "./DecisionFeedTrouble";
import {
  decisionFixture,
  decisionStorageFixture,
  fixtureNow,
  fixtureScope,
} from "./fixtures.test-fixtures";
import { persistDecisionDisposition, queueDecisionFeedback, readDecisionHistory } from "./history";
import { decisionAnchor, decisionKey, HandoffRefused, type SendDecisionHandoff } from "./model";
import { useDecisionQueue, type UseDecisionQueueOptions } from "./useDecisionQueue";

const card = decisionFixture();
const candidates = [card];
const article = (screen: Screen) => screen.getByRole("article", { name: card.title });

function Queue({ focused, ...options }: UseDecisionQueueOptions & { focused?: boolean }) {
  const queue = useDecisionQueue(options);
  return (
    <SharedTooltipProvider>
      {queue.cards.map((item) => (
        <DecisionCard
          key={item.key}
          card={item}
          actions={queue.actions}
          focused={Boolean(focused)}
          projectLabel="Fixture project"
          threadLabel="Fixture thread"
        />
      ))}
      <DecisionFeedTrouble {...queue.trouble} />
      {queue.hiddenCount > 0 && <button onClick={queue.showHidden}>Show hidden</button>}
    </SharedTooltipProvider>
  );
}

/** Unsent replies are kept in the page's own storage, so a test takes away what it leaves. */
function unsentReplies() {
  const clear = () => window.localStorage.removeItem("t3code:workspace-decision-sends:v1");
  clear();
  return { [Symbol.dispose]: clear };
}

const windows = ["One", "Two"];

/** The same queue open in two windows. */
function TwoWindows(options: UseDecisionQueueOptions) {
  return windows.map((name) => (
    <section key={name} aria-label={name}>
      <Queue {...options} />
    </section>
  ));
}

describe("the shared decision card", () => {
  it("D22: never sends on render, choice or cancellation and focuses a sidebar target", async () => {
    const sendHandoff = vi.fn<SendDecisionHandoff>().mockResolvedValue({ messageId: "unused" });
    const storage = decisionStorageFixture();
    await using screen = await render(
      <Queue candidates={candidates} focused sendHandoff={sendHandoff} storage={storage} />,
    );
    await expect.element(article(screen)).toHaveFocus();
    await expect
      .element(article(screen))
      .toHaveAttribute("id", decisionAnchor({ key: decisionKey(card) }));
    expect(sendHandoff).not.toHaveBeenCalled();
    await article(screen).getByRole("button", { name: "Use the short cover" }).click();
    await expect
      .element(article(screen).getByText("Please use the short cover layout."))
      .toBeVisible();
    expect(sendHandoff).not.toHaveBeenCalled();
    await article(screen).getByRole("button", { name: "Cancel" }).click();
    await expect
      .element(article(screen).getByRole("button", { name: "Use the short cover" }))
      .toHaveFocus();
    expect(sendHandoff).not.toHaveBeenCalled();
  });

  it("D6, D22: sends a confirmed typed reply once to the owning thread and keeps the receipt after remount", async () => {
    const sendHandoff = vi
      .fn<SendDecisionHandoff>()
      .mockResolvedValue({ messageId: "sent-message-42" });
    const storage = decisionStorageFixture();
    await using screen = await render(
      <Queue candidates={candidates} sendHandoff={sendHandoff} storage={storage} />,
    );
    await article(screen).getByRole("button", { name: "Other…" }).click();
    await article(screen)
      .getByRole("textbox", { name: "Reply" })
      .fill("Use the short cover with a new title.");
    await article(screen).getByRole("button", { name: "Review reply" }).click();
    expect(sendHandoff).not.toHaveBeenCalled();
    await article(screen).getByRole("button", { name: "Confirm and send" }).click();
    await expect
      .element(article(screen).getByRole("status"))
      .toHaveTextContent("Sent to Fixture thread");
    expect(sendHandoff).toHaveBeenCalledExactlyOnceWith({
      scope: fixtureScope,
      cardId: decisionKey(card),
      clientRequestId: expect.any(String),
      text: "Use the short cover with a new title.",
    });
    expect(readDecisionHistory(storage)).toMatchObject([
      { type: "sent", messageId: "sent-message-42" },
    ]);
    await screen.unmount();
    await using remounted = await render(<Queue storage={storage} />);
    await expect
      .element(article(remounted).getByRole("status"))
      .toHaveTextContent("Sent to Fixture thread");
    expect(sendHandoff).toHaveBeenCalledTimes(1);
  });

  it("D8: preserves the draft and idempotency key across an ambiguous send failure and retry", async () => {
    const sendHandoff = vi
      .fn<SendDecisionHandoff>()
      .mockRejectedValueOnce(new Error("Connection interrupted"))
      .mockResolvedValueOnce({ messageId: "accepted" });
    const storage = decisionStorageFixture();
    await using screen = await render(
      <Queue candidates={candidates} sendHandoff={sendHandoff} storage={storage} />,
    );
    await article(screen).getByRole("button", { name: "Use the short cover" }).click();
    await article(screen).getByRole("button", { name: "Confirm and send" }).click();
    await expect
      .element(article(screen).getByRole("alert"))
      .toHaveTextContent("Connection interrupted");
    await article(screen).getByRole("button", { name: "Confirm and send" }).click();
    await expect.element(article(screen).getByRole("status")).toBeVisible();
    expect(sendHandoff.mock.calls).toHaveLength(2);
    expect(sendHandoff.mock.calls[0]).toEqual(sendHandoff.mock.calls[1]);
  });

  it("D22: requires a new confirmation if the card changes while the reply is under review", async () => {
    const sendHandoff = vi.fn<SendDecisionHandoff>();
    const storage = decisionStorageFixture();
    await using screen = await render(
      <Queue candidates={candidates} sendHandoff={sendHandoff} storage={storage} />,
    );
    await article(screen).getByRole("button", { name: "Use the short cover" }).click();
    await screen.rerender(
      <Queue
        candidates={[
          { ...card, summary: "The long cover has changed.", updatedAt: card.updatedAt + 1 },
        ]}
        sendHandoff={sendHandoff}
        storage={storage}
      />,
    );
    await article(screen).getByRole("button", { name: "Confirm and send" }).click();
    await expect
      .element(article(screen).getByRole("alert"))
      .toHaveTextContent(
        "This decision changed. Review the latest details before sending a reply.",
      );
    expect(sendHandoff).not.toHaveBeenCalled();
  });

  it("D10, D11: requires a dismissal reason, then keeps its note and dismissal after remount", async () => {
    const storage = decisionStorageFixture();
    await using screen = await render(<Queue candidates={candidates} storage={storage} />);
    await article(screen).getByRole("button", { name: "Dismiss", exact: true }).click();
    await expect
      .element(article(screen).getByRole("button", { name: "Dismiss decision" }))
      .toBeDisabled();
    await article(screen).getByRole("radio", { name: "Not relevant" }).click();
    await article(screen)
      .getByRole("textbox", { name: "Note (optional)" })
      .fill("Already covered by the guide.");
    await article(screen).getByRole("button", { name: "Dismiss decision" }).click();
    await expect.element(article(screen)).not.toBeInTheDocument();
    await screen.unmount();
    await using remounted = await render(<Queue candidates={candidates} storage={storage} />);
    await expect.element(article(remounted)).not.toBeInTheDocument();
    expect(readDecisionHistory(storage)).toMatchObject([
      { type: "dismissed", reason: "not-relevant", note: "Already covered by the guide." },
    ]);
  });

  it("D9: keeps a snooze across remount and wakes on its timer", async () => {
    using _clock = fakeTimers();
    const storage = decisionStorageFixture();
    await using screen = await render(<Queue candidates={candidates} storage={storage} />);
    await act(() =>
      (
        article(screen)
          .getByRole("button", { name: "Snooze", exact: true })
          .element() as HTMLButtonElement
      ).click(),
    );
    await act(() =>
      (
        article(screen).getByRole("button", { name: "1 hour" }).element() as HTMLButtonElement
      ).click(),
    );
    expect(article(screen).query()).toBeNull();
    await screen.unmount();
    await using remounted = await render(<Queue candidates={candidates} storage={storage} />);
    expect(article(remounted).query()).toBeNull();
    await act(() => vi.advanceTimersByTime(3_600_000));
    expect(article(remounted).getByRole("heading", { name: card.title }).element()).toBeVisible();
  });

  it("D9, D23: records personal actions as handled without starting a turn", async () => {
    const sendHandoff = vi.fn<SendDecisionHandoff>();
    const storage = decisionStorageFixture();
    await using screen = await render(
      <Queue
        candidates={[{ ...card, owner: "personal", kind: "personal-action" }]}
        sendHandoff={sendHandoff}
        storage={storage}
      />,
    );
    await expect
      .element(article(screen).getByRole("button", { name: "Other…" }))
      .not.toBeInTheDocument();
    await article(screen).getByRole("button", { name: "Mark handled" }).click();
    await article(screen).getByRole("button", { name: "Confirm handled" }).click();
    await expect.element(article(screen)).not.toBeInTheDocument();
    expect(readDecisionHistory(storage)).toMatchObject([{ type: "handled" }]);
    expect(sendHandoff).not.toHaveBeenCalled();
  });

  it("D8: a reload part way through a send keeps its text and ID for the retry", async () => {
    const sendHandoff = vi
      .fn<SendDecisionHandoff>()
      .mockRejectedValueOnce(new Error("Connection interrupted"))
      .mockResolvedValueOnce({ messageId: "accepted" });
    const storage = decisionStorageFixture();
    const queue = <Queue candidates={candidates} sendHandoff={sendHandoff} storage={storage} />;
    await using screen = await render(queue);
    await article(screen).getByRole("button", { name: "Use the short cover" }).click();
    await article(screen).getByRole("button", { name: "Confirm and send" }).click();
    await expect.element(article(screen).getByRole("alert")).toBeVisible();
    await screen.unmount();
    await using reloaded = await render(queue);
    await expect
      .element(article(reloaded).getByRole("alert"))
      .toHaveTextContent("Couldn’t confirm the reply was sent.");
    await expect.element(document.body).toHaveFocus();
    await article(reloaded).getByRole("button", { name: "Confirm and send" }).click();
    await expect.element(article(reloaded).getByRole("status")).toBeVisible();
    expect(sendHandoff.mock.calls[1]).toEqual(sendHandoff.mock.calls[0]);
  });

  it("D8: a message the host refused is retried as a new one", async () => {
    const sendHandoff = vi
      .fn<SendDecisionHandoff>()
      .mockRejectedValueOnce(new HandoffRefused({ message: "Couldn’t send message" }))
      .mockResolvedValueOnce({ messageId: "accepted" });
    const storage = decisionStorageFixture();
    await using screen = await render(
      <Queue candidates={candidates} sendHandoff={sendHandoff} storage={storage} />,
    );
    await article(screen).getByRole("button", { name: "Use the short cover" }).click();
    const send = article(screen).getByRole("button", { name: "Confirm and send" });
    await send.click();
    await expect
      .element(article(screen).getByRole("alert"))
      .toHaveTextContent("Couldn’t send message");
    await send.click();
    await expect.element(article(screen).getByRole("status")).toBeVisible();
    const [first, second] = sendHandoff.mock.calls.map(([request]) => request.clientRequestId);
    expect(second).not.toBe(first);
  });

  it("never sends a saved reply to another chat that takes its card over", async () => {
    using _unsent = unsentReplies();
    const sendHandoff = vi
      .fn<SendDecisionHandoff>()
      .mockRejectedValueOnce(new Error("Connection interrupted"))
      .mockResolvedValueOnce({ messageId: "accepted" });
    const storage = decisionStorageFixture();
    const links = ["https://example.com/cover"];
    const first = { ...card, links };
    const otherChat = { ...fixtureScope, threadId: "other-thread" };
    const takeover = {
      ...first,
      scope: otherChat,
      askedAt: card.askedAt + 1,
      updatedAt: card.updatedAt + 1,
    };
    await using screen = await render(
      <Queue candidates={[first]} sendHandoff={sendHandoff} storage={storage} />,
    );
    await article(screen).getByRole("button", { name: "Use the short cover" }).click();
    await article(screen).getByRole("button", { name: "Confirm and send" }).click();
    await expect.element(article(screen).getByRole("alert")).toBeVisible();
    await screen.unmount();

    await using reloaded = await render(
      <Queue candidates={[first, takeover]} sendHandoff={sendHandoff} storage={storage} />,
    );
    const moved = article(reloaded);
    await expect.element(moved).toHaveAttribute("id", decisionAnchor({ key: decisionKey(card) }));
    await expect
      .element(moved.getByRole("button", { name: "Confirm and send" }))
      .not.toBeInTheDocument();
    await expect
      .element(moved.getByRole("alert"))
      .toHaveTextContent(
        "You wrote this for another chat or an earlier version, and it may have arrived. Check it before sending it to Fixture thread.",
      );
    await expect
      .element(moved.getByRole("textbox", { name: "Reply" }))
      .toHaveValue("Please use the short cover layout.");
    await moved.getByRole("button", { name: "Review reply" }).click();
    await expect.element(moved.getByText("Send to Fixture thread?")).toBeVisible();
    expect(sendHandoff).toHaveBeenCalledTimes(1);
    await moved.getByRole("button", { name: "Confirm and send" }).click();
    await expect.element(moved.getByRole("status")).toBeVisible();
    const [before, after] = sendHandoff.mock.calls.map(([request]) => request);
    expect(before!.scope).toEqual(fixtureScope);
    expect(after).toMatchObject({ scope: otherChat, text: "Please use the short cover layout." });
    expect(after!.clientRequestId).not.toBe(before!.clientRequestId);
  });

  it("warns that an earlier reply may have arrived before it sends any other", async () => {
    using _unsent = unsentReplies();
    const sendHandoff = vi
      .fn<SendDecisionHandoff>()
      .mockRejectedValueOnce(new Error("Connection interrupted"))
      .mockResolvedValueOnce({ messageId: "accepted" });
    const storage = decisionStorageFixture();
    const queue = (updatedAt: number) => (
      <Queue candidates={[{ ...card, updatedAt }]} sendHandoff={sendHandoff} storage={storage} />
    );
    await using screen = await render(queue(card.updatedAt));
    const warning = article(screen).getByText("Your earlier reply may already have arrived.");
    await article(screen).getByRole("button", { name: "Use the short cover" }).click();
    await article(screen).getByRole("button", { name: "Confirm and send" }).click();
    await expect.element(article(screen).getByRole("alert")).toBeVisible();
    await expect.element(warning).not.toBeInTheDocument();
    await screen.rerender(queue(card.updatedAt + 1));
    await article(screen).getByRole("button", { name: "Use the short cover" }).click();
    await expect.element(article(screen).getByText("Send to Fixture thread?")).toBeVisible();
    await expect.element(warning).toBeVisible();
    await article(screen).getByRole("button", { name: "Confirm and send" }).click();
    await expect.element(article(screen).getByRole("status")).toBeVisible();
    const [first, second] = sendHandoff.mock.calls.map(([request]) => request.clientRequestId);
    expect(second).not.toBe(first);
  });

  it("keeps a reply under review when its card changes, for another look", async () => {
    using _unsent = unsentReplies();
    const sendHandoff = vi.fn<SendDecisionHandoff>().mockResolvedValue({ messageId: "accepted" });
    const storage = decisionStorageFixture();
    const queue = (updatedAt: number) => (
      <Queue candidates={[{ ...card, updatedAt }]} sendHandoff={sendHandoff} storage={storage} />
    );
    await using screen = await render(queue(card.updatedAt));
    await article(screen).getByRole("button", { name: "Other…" }).click();
    await article(screen).getByRole("textbox", { name: "Reply" }).fill("Use the tall cover.");
    await article(screen).getByRole("button", { name: "Review reply" }).click();
    await screen.rerender(queue(card.updatedAt + 1));
    await article(screen).getByRole("button", { name: "Confirm and send" }).click();
    await expect
      .element(article(screen).getByRole("alert"))
      .toHaveTextContent(
        "This decision changed. Review the latest details before sending a reply.",
      );
    await expect
      .element(article(screen).getByRole("textbox", { name: "Reply" }))
      .toHaveValue("Use the tall cover.");
    expect(sendHandoff).not.toHaveBeenCalled();
    await article(screen).getByRole("button", { name: "Review reply" }).click();
    await article(screen).getByRole("button", { name: "Confirm and send" }).click();
    await expect.element(article(screen).getByRole("status")).toBeVisible();
    expect(sendHandoff).toHaveBeenCalledTimes(1);
  });

  it("sends a reply open in two windows under one ID, and shows it going in both", async () => {
    using _unsent = unsentReplies();
    const hold = Promise.withResolvers<{ readonly messageId: string }>();
    const sendHandoff = vi
      .fn<SendDecisionHandoff>()
      .mockReturnValueOnce(hold.promise)
      .mockResolvedValueOnce({ messageId: "accepted" });
    const storage = decisionStorageFixture();
    await using screen = await render(
      <TwoWindows candidates={candidates} sendHandoff={sendHandoff} storage={storage} />,
    );
    const cardIn = (name: string) => screen.getByRole("region", { name }).getByRole("article");
    for (const name of windows) {
      await cardIn(name).getByRole("button", { name: "Use the short cover" }).click();
    }
    await cardIn("One").getByRole("button", { name: "Confirm and send" }).click();
    await expect.element(cardIn("Two").getByRole("button", { name: "Sending…" })).toBeDisabled();
    await expect.element(cardIn("Two").getByRole("button", { name: "Other…" })).toBeDisabled();
    hold.reject(new Error("Connection interrupted"));
    await expect
      .element(cardIn("Two").getByRole("alert"))
      .toHaveTextContent("Couldn’t confirm the reply was sent.");
    await cardIn("Two").getByRole("button", { name: "Confirm and send" }).click();
    for (const name of windows) {
      await expect.element(cardIn(name).getByText("Sent to Fixture thread")).toBeVisible();
    }
    const [first, second] = sendHandoff.mock.calls.map(([request]) => request.clientRequestId);
    expect(second).toBe(first);
  });

  it("sends nothing from a second window that was waiting while the first one sent", async () => {
    using _unsent = unsentReplies();
    const hold = Promise.withResolvers<{ readonly messageId: string }>();
    const sendHandoff = vi.fn<SendDecisionHandoff>().mockReturnValue(hold.promise);
    const storage = decisionStorageFixture();
    await using screen = await render(
      <TwoWindows candidates={candidates} sendHandoff={sendHandoff} storage={storage} />,
    );
    const cardIn = (name: string) => screen.getByRole("region", { name }).getByRole("article");
    const confirms: HTMLButtonElement[] = [];
    for (const name of windows) {
      await cardIn(name).getByRole("button", { name: "Use the short cover" }).click();
      const confirm = cardIn(name).getByRole("button", { name: "Confirm and send" });
      confirms.push(confirm.element() as HTMLButtonElement);
    }
    // Both clicks land before either window hears of the other's.
    await act(() => confirms.forEach((button) => button.click()));
    hold.resolve({ messageId: "accepted" });
    for (const name of windows) {
      await expect.element(cardIn(name).getByText("Sent to Fixture thread")).toBeVisible();
    }
    expect(sendHandoff).toHaveBeenCalledTimes(1);
  });

  it("keeps a refused reply after a reload, until it is discarded", async () => {
    using _unsent = unsentReplies();
    const sendHandoff = vi
      .fn<SendDecisionHandoff>()
      .mockRejectedValue(new HandoffRefused({ message: "Couldn’t send message" }));
    const storage = decisionStorageFixture();
    const queue = <Queue candidates={candidates} sendHandoff={sendHandoff} storage={storage} />;
    await using screen = await render(queue);
    await article(screen).getByRole("button", { name: "Other…" }).click();
    await article(screen).getByRole("textbox", { name: "Reply" }).fill("Use the tall cover.");
    await article(screen).getByRole("button", { name: "Review reply" }).click();
    await article(screen).getByRole("button", { name: "Confirm and send" }).click();
    await expect.element(article(screen).getByRole("alert")).toBeVisible();
    await screen.unmount();

    await using reloaded = await render(queue);
    await expect.element(article(reloaded).getByText("Use the tall cover.")).toBeVisible();
    await expect
      .element(article(reloaded).getByRole("alert"))
      .toHaveTextContent("Couldn’t send the reply.");
    await article(reloaded).getByRole("button", { name: "Confirm and send" }).click();
    await vi.waitFor(() => expect(sendHandoff).toHaveBeenCalledTimes(2));
    const [first, second] = sendHandoff.mock.calls.map(([request]) => request.clientRequestId);
    expect(second).not.toBe(first);
    await article(reloaded).getByRole("button", { name: "Discard reply" }).click();
    await expect
      .element(article(reloaded).getByText("Use the tall cover."))
      .not.toBeInTheDocument();
    await reloaded.unmount();

    await using again = await render(queue);
    await expect.element(article(again)).toBeVisible();
    await expect.element(article(again).getByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps a reply that went out when its receipt can’t be saved, so a reload can’t repeat it", async () => {
    using _unsent = unsentReplies();
    const sendHandoff = vi.fn<SendDecisionHandoff>().mockResolvedValue({ messageId: "accepted" });
    const storage = decisionStorageFixture();
    storage.setItem = () => {
      throw new DOMException("Full", "QuotaExceededError");
    };
    const queue = <Queue candidates={candidates} sendHandoff={sendHandoff} storage={storage} />;
    await using screen = await render(queue);
    await article(screen).getByRole("button", { name: "Use the short cover" }).click();
    await article(screen).getByRole("button", { name: "Confirm and send" }).click();
    await expect.element(article(screen).getByText(/Receipt couldn’t be saved/)).toBeVisible();
    await screen.unmount();

    await using reloaded = await render(queue);
    await article(reloaded).getByRole("button", { name: "Confirm and send" }).click();
    await expect.element(article(reloaded).getByText(/Receipt couldn’t be saved/)).toBeVisible();
    expect(sendHandoff.mock.calls[1]).toEqual(sendHandoff.mock.calls[0]);
  });

  it("D8: the receipt shows the time it was sent", async () => {
    const storage = decisionStorageFixture();
    const sendHandoff = vi.fn<SendDecisionHandoff>().mockResolvedValue({ messageId: "accepted" });
    await using screen = await render(
      <Queue candidates={candidates} sendHandoff={sendHandoff} storage={storage} />,
    );
    await article(screen).getByRole("button", { name: "Use the short cover" }).click();
    await article(screen).getByRole("button", { name: "Confirm and send" }).click();
    await expect.element(article(screen).getByText(/^\d{1,2}:\d\d/)).toBeVisible();
  });

  it("D23: a personal item offers no reply and starts no turn", async () => {
    const sendHandoff = vi.fn<SendDecisionHandoff>();
    const storage = decisionStorageFixture();
    const personal = decisionFixture({ owner: "personal", kind: "follow-up" });
    await using screen = await render(
      <Queue candidates={[personal]} sendHandoff={sendHandoff} storage={storage} />,
    );
    await expect
      .element(article(screen).getByRole("button", { name: "Use the short cover" }))
      .not.toBeInTheDocument();
    await expect
      .element(article(screen).getByRole("button", { name: "Other…" }))
      .not.toBeInTheDocument();
    await article(screen).getByRole("button", { name: "Mark handled" }).click();
    await article(screen).getByRole("button", { name: "Confirm handled" }).click();
    expect(readDecisionHistory(storage)).toMatchObject([{ type: "handled" }]);
    expect(sendHandoff).not.toHaveBeenCalled();
  });

  it("D24: a draft reads as a draft, in its own box with its line breaks", async () => {
    const storage = decisionStorageFixture();
    const draft = decisionFixture({ kind: "draft", draftText: "Hi Sam,\nThe cover is ready." });
    await using screen = await render(<Queue candidates={[draft]} storage={storage} />);
    await expect.element(article(screen).getByText("Fixture project › Draft")).toBeVisible();
    const box = article(screen).getByText(/The cover is ready\./);
    await expect.element(box).toHaveStyle({ whiteSpace: "pre-wrap" });
    expect(getComputedStyle(box.element()).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
  });

  it("updates an already mounted queue when another queue writes to the same storage", async () => {
    const storage = decisionStorageFixture();
    const sendHandoff = vi
      .fn<SendDecisionHandoff>()
      .mockResolvedValue({ messageId: "shared-message" });
    await using first = await render(
      <Queue candidates={candidates} sendHandoff={sendHandoff} storage={storage} />,
    );
    await using second = await render(<Queue candidates={candidates} storage={storage} />);
    await article(first).getByRole("button", { name: "Use the short cover" }).click();
    await article(first).getByRole("button", { name: "Confirm and send" }).click();
    await expect
      .element(article(second).getByRole("status"))
      .toHaveTextContent("Sent to Fixture thread");
  });

  it("keeps English controls and the original thread name when the app uses German", async () => {
    const storage = decisionStorageFixture();
    const sendHandoff = vi
      .fn<SendDecisionHandoff>()
      .mockResolvedValue({ messageId: "english-message" });
    await using screen = await render(
      <Queue candidates={candidates} sendHandoff={sendHandoff} storage={storage} />,
      { locale: "de" },
    );
    await expect.element(article(screen).getByRole("button", { name: "Snooze" })).toBeVisible();
    await article(screen).getByRole("button", { name: "Use the short cover" }).click();
    await expect.element(article(screen).getByText("Send to Fixture thread?")).toBeVisible();
    await article(screen).getByRole("button", { name: "Confirm and send" }).click();
    await expect
      .element(article(screen).getByRole("status"))
      .toHaveTextContent("Sent to Fixture thread");
  });

  it("gets every answer to the feed once, after an outage, and to every other device", async () => {
    type Event = { readonly eventId: string; readonly type: string };
    const events: Event[] = [];
    let status = 503;
    let refused = 0;
    const fetch = vi.spyOn(window, "fetch").mockImplementation(async (input, init) => {
      const { pathname } = new URL(String(input), window.location.href);
      if (pathname === "/workspace-feeds.json") return new Response(null, { status: 404 });
      if (init?.method === "POST") {
        if (status !== 200) {
          refused++;
          return new Response(null, { status });
        }
        const { version: _, ...event } = JSON.parse(String(init.body));
        events.push(event);
        return Response.json({ version: 1, result: "created" });
      }
      // The latest of each kind of answer, in the order they got here.
      const latest = new Map<string, Event>();
      for (const event of events) {
        const kind = ["sent", "restored"].includes(event.type) ? event.type : "hidden";
        latest.delete(kind);
        latest.set(kind, event);
      }
      return Response.json({ version: 1, candidates, feedback: [...latest.values()] });
    });
    const sendHandoff = vi.fn<SendDecisionHandoff>().mockResolvedValue({ messageId: "message" });
    const feed = { feedPath: "/decisions", feedbackPath: "/feedback", sendHandoff };
    const types = () => events.map((event) => event.type);
    const here = decisionStorageFixture();
    const elsewhere = decisionStorageFixture();
    try {
      await using screen = await render(<Queue {...feed} storage={here} />);
      await article(screen).getByRole("button", { name: "Mark handled" }).click();
      await article(screen).getByRole("button", { name: "Confirm handled" }).click();
      await expect.element(article(screen)).not.toBeInTheDocument();
      await expect.element(screen.getByText("1 answer wasn’t saved.")).toBeVisible();
      status = 401;
      refused = 0;
      await screen.getByRole("button", { name: "Try again" }).click();
      await vi.waitFor(() => expect(refused).toBe(1));
      await expect.element(screen.getByText("1 answer wasn’t saved.")).toBeVisible();
      expect(types()).toEqual([]);
      status = 200;
      await screen.getByRole("button", { name: "Try again" }).click();
      await expect.element(screen.getByText("1 answer wasn’t saved.")).not.toBeInTheDocument();
      expect(types()).toEqual(["handled"]);
      expect(here.length).toBe(1);
      await screen.unmount();

      await using other = await render(<Queue {...feed} storage={elsewhere} />);
      await other.getByRole("button", { name: "Show hidden" }).click();
      await expect.element(article(other)).toBeVisible();
      await vi.waitFor(() => expect(types()).toEqual(["handled", "restored"]));
      await article(other).getByRole("button", { name: "Mark handled" }).click();
      await article(other).getByRole("button", { name: "Confirm handled" }).click();
      await vi.waitFor(() => expect(types()).toHaveLength(3));
      await other.getByRole("button", { name: "Show hidden" }).click();
      await vi.waitFor(() => expect(types()).toHaveLength(4));

      // Brought back, although this device still remembers handling it.
      await using back = await render(<Queue {...feed} storage={here} />);
      await article(back).getByRole("button", { name: "Use the short cover" }).click();
      await article(back).getByRole("button", { name: "Confirm and send" }).click();
      await vi.waitFor(() =>
        expect(types()).toEqual(["handled", "restored", "handled", "restored", "sent"]),
      );
      await other.unmount();
      await using last = await render(<Queue {...feed} storage={decisionStorageFixture()} />);
      await expect
        .element(article(last).getByRole("status"))
        .toHaveTextContent("Sent to Fixture thread");
      await expect
        .element(last.getByRole("button", { name: "Show hidden" }))
        .not.toBeInTheDocument();
      expect(new Set(events.map((event) => event.eventId)).size).toBe(5);
    } finally {
      fetch.mockRestore();
    }
  });

  it("keeps an answer the feed refuses until it is discarded", async () => {
    let posts = 0;
    const fetch = vi.spyOn(window, "fetch").mockImplementation(async (input, init) => {
      const { pathname } = new URL(String(input), window.location.href);
      if (pathname === "/workspace-feeds.json") return new Response(null, { status: 404 });
      if (init?.method !== "POST") return Response.json({ version: 1, candidates });
      posts++;
      return new Response(null, { status: 400 });
    });
    const feed = { feedPath: "/decisions", feedbackPath: "/feedback" };
    const storage = decisionStorageFixture();
    try {
      await using screen = await render(<Queue {...feed} storage={storage} />);
      await article(screen).getByRole("button", { name: "Mark handled" }).click();
      await article(screen).getByRole("button", { name: "Confirm handled" }).click();
      const refused = screen.getByText("1 answer can’t be saved.");
      await expect.element(refused).toBeVisible();
      await expect.element(screen.getByText("1 answer wasn’t saved.")).not.toBeInTheDocument();
      await screen.getByRole("button", { name: "Try again" }).click();
      await vi.waitFor(() => expect(posts).toBe(2));
      expect(storage.length).toBe(2);
      await screen.getByRole("button", { name: "Discard" }).click();
      await expect.element(refused).not.toBeInTheDocument();
      expect(storage.length).toBe(1);
      await expect.element(article(screen)).not.toBeInTheDocument();
      await screen.unmount();
      await using reopened = await render(<Queue {...feed} storage={storage} />);
      await expect.element(reopened.getByRole("button", { name: "Show hidden" })).toBeVisible();
      expect(posts).toBe(2);
    } finally {
      fetch.mockRestore();
    }
  });

  it("believes the newest answer over a refused one, and over an older poll", async () => {
    const accepted: unknown[] = [];
    let offline = false;
    const fetch = vi.spyOn(window, "fetch").mockImplementation(async (input, init) => {
      const { pathname } = new URL(String(input), window.location.href);
      if (pathname === "/workspace-feeds.json") return new Response(null, { status: 404 });
      if (offline) return new Response(null, { status: 503 });
      if (init?.method !== "POST") {
        return Response.json({ version: 1, candidates, feedback: accepted });
      }
      const { version: _, ...event } = JSON.parse(String(init.body));
      if (event.type !== "restored") return new Response(null, { status: 400 });
      accepted.push(event);
      return Response.json({ version: 1, result: "created" });
    });
    const feed = { feedPath: "/decisions", feedbackPath: "/feedback" };
    const storage = decisionStorageFixture();
    const handle = async (screen: Screen) => {
      await article(screen).getByRole("button", { name: "Mark handled" }).click();
      await article(screen).getByRole("button", { name: "Confirm handled" }).click();
      await expect.element(article(screen)).not.toBeInTheDocument();
    };
    try {
      await using first = await render(<Queue {...feed} storage={storage} />);
      await handle(first);
      await expect.element(first.getByText("1 answer can’t be saved.")).toBeVisible();
      await first.getByRole("button", { name: "Show hidden" }).click();
      await vi.waitFor(() => expect(accepted).toHaveLength(1));
      await first.unmount();
      await using second = await render(<Queue {...feed} storage={storage} />);
      await using _third = await render(<Queue {...feed} storage={storage} />);
      const shown = () => document.querySelectorAll("article").length;
      await vi.waitFor(() => expect(shown()).toBe(2));

      offline = true;
      await handle(second);
      await vi.waitFor(() => expect(shown()).toBe(0));
    } finally {
      fetch.mockRestore();
    }
  });

  it("sends a waiting answer once from two windows, and only while one is open", async () => {
    const posts: { readonly signal: AbortSignal; readonly answer: (value: Response) => void }[] =
      [];
    const fetch = vi.spyOn(window, "fetch").mockImplementation(async (input, init) => {
      const { pathname } = new URL(String(input), window.location.href);
      if (pathname === "/workspace-feeds.json") return new Response(null, { status: 404 });
      if (init?.method !== "POST") return Response.json({ version: 1, candidates });
      const { promise, resolve, reject } = Promise.withResolvers<Response>();
      init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
      posts.push({ signal: init.signal!, answer: resolve });
      return promise;
    });
    const feed = { feedPath: "/decisions", feedbackPath: "/feedback" };
    const storage = decisionStorageFixture();
    queueDecisionFeedback(storage, {
      version: 1,
      eventId: "waiting",
      cardId: decisionKey(card),
      scope: fixtureScope,
      kind: card.kind,
      type: "handled",
      at: fixtureNow,
    });
    try {
      await using first = await render(<Queue {...feed} storage={storage} />);
      await using second = await render(<Queue {...feed} storage={storage} />);
      await vi.waitFor(() => expect(posts).toHaveLength(1));
      await first.unmount();
      expect(posts[0]!.signal.aborted).toBe(true);
      await vi.waitFor(() => expect(posts).toHaveLength(2));
      posts[1]!.answer(Response.json({ version: 1, result: "created" }));
      await vi.waitFor(() => expect(storage.length).toBe(0));
      await second.unmount();
      expect(posts).toHaveLength(2);
    } finally {
      fetch.mockRestore();
    }
  });

  it("keeps the last of several answers given since the feed was read", async () => {
    using _clock = fakeTimers({ now: fixtureNow });
    const fetch = vi
      .spyOn(window, "fetch")
      .mockImplementation(async (input) =>
        String(input) === "/workspace-feeds.json"
          ? new Response(null, { status: 404 })
          : Response.json({ version: 1, candidates }),
      );
    const storage = decisionStorageFixture();
    const key = decisionKey(card);
    const base = { cardId: key, scope: fixtureScope, kind: card.kind, identities: [key] };
    const snoozed = { ...base, eventId: "a", type: "snoozed", at: fixtureNow - 2 } as const;
    try {
      await using screen = await render(<Queue feedPath="/decisions" storage={storage} />);
      await vi.waitFor(() => expect(article(screen).query()).not.toBeNull());
      await act(() => {
        persistDecisionDisposition(storage, { ...snoozed, until: fixtureNow - 1 });
        persistDecisionDisposition(storage, {
          ...base,
          eventId: "b",
          type: "handled",
          at: fixtureNow,
        });
      });
      expect(article(screen).query()).toBeNull();
    } finally {
      fetch.mockRestore();
    }
  });

  it("never waits for an answer to read the cards, or cuts either short to start again", async () => {
    const posts: AbortSignal[] = [];
    const reads: { readonly signal: AbortSignal; readonly answer: () => void }[] = [];
    const fetch = vi.spyOn(window, "fetch").mockImplementation(async (input, init) => {
      const { pathname } = new URL(String(input), window.location.href);
      // The rest of the app looks for its server here too.
      if (pathname !== "/decisions" && pathname !== "/feedback") {
        return new Response(null, { status: 404 });
      }
      const { promise, resolve } = Promise.withResolvers<Response>();
      if (init?.method === "POST") posts.push(init.signal!);
      else {
        const answer = () => resolve(Response.json({ version: 1, candidates }));
        reads.push({ signal: init!.signal!, answer });
      }
      return promise;
    });
    const feed = { feedPath: "/decisions", feedbackPath: "/feedback" };
    const storage = decisionStorageFixture();
    const hide = async (screen: Screen) => {
      await article(screen).getByRole("button", { name: "Mark handled" }).click();
      await article(screen).getByRole("button", { name: "Confirm handled" }).click();
      await expect.element(article(screen)).not.toBeInTheDocument();
    };
    try {
      await using screen = await render(<Queue {...feed} storage={storage} />);
      await vi.waitFor(() => expect(reads).toHaveLength(1));
      reads[0]!.answer();
      await hide(screen);
      await vi.waitFor(() => expect([posts.length, reads.length]).toEqual([1, 2]));
      // Both are still running, so these wait for them.
      await screen.getByRole("button", { name: "Show hidden" }).click();
      await hide(screen);
      await screen.getByRole("button", { name: "Show hidden" }).click();
      await expect.element(article(screen)).toBeVisible();
      expect([posts.length, reads.length]).toEqual([1, 2]);
      reads[1]!.answer();
      await vi.waitFor(() => expect(reads).toHaveLength(3));
      // What that read had missed still counts.
      await expect.element(article(screen)).toBeVisible();
      reads[2]!.answer();
      await expect.element(article(screen)).toBeVisible();
      expect([posts.length, reads.length]).toEqual([1, 3]);
      expect([...posts, ...reads.map((read) => read.signal)].some((s) => s.aborted)).toBe(false);
    } finally {
      fetch.mockRestore();
    }
  });

  it("keeps the cards and says so when the feed breaks", async () => {
    using _clock = fakeTimers();
    let body: unknown = { version: 1, candidates };
    const fetch = vi
      .spyOn(window, "fetch")
      .mockImplementation(async (input) =>
        String(input) === "/workspace-feeds.json"
          ? new Response(null, { status: 404 })
          : Response.json(body),
      );
    const shown = (check: () => void) => vi.waitFor(check);
    const stale = (screen: Screen) => screen.getByText("Decisions may be out of date.");
    try {
      await using screen = await render(
        <Queue feedPath="/decisions" storage={decisionStorageFixture()} />,
      );
      await shown(() => expect(article(screen).query()).not.toBeNull());
      expect(stale(screen).query()).toBeNull();
      body = { version: 1, candidates: "none" };
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      await shown(() => expect(stale(screen).query()).not.toBeNull());
      expect(article(screen).query()).not.toBeNull();
      body = { version: 1, candidates: [] };
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      await shown(() => expect(article(screen).query()).toBeNull());
      expect(stale(screen).query()).toBeNull();
    } finally {
      fetch.mockRestore();
    }
  });
});
