import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render, type Screen } from "../../../test/render";
import { SharedTooltipProvider } from "../../components/ui/shared-tooltip";
import { DecisionCard } from "./DecisionCard";
import { decisionFixture, decisionStorageFixture, fixtureScope } from "./fixtures.test-fixtures";
import { readDecisionHistory } from "./history";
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
    </SharedTooltipProvider>
  );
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
});
