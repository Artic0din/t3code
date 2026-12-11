import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { decisionFixture, decisionStorageFixture } from "./fixtures.test-fixtures";
import { queueDecisionFeedback } from "./history";
import { decisionKey } from "./model";
import { useDecisionQueue } from "./useDecisionQueue";

const card = decisionFixture();
const feed = { feedPath: "/decisions", feedbackPath: "/feedback" };

function Queue({ storage }: { readonly storage: Storage }) {
  const { cards, trouble } = useDecisionQueue({ ...feed, storage });
  return <p>{`${cards.length} cards, ${trouble.unsaved} unsaved, ${trouble.outOfDate}`}</p>;
}

it("sends and reads nothing while the feed's address is unknown", async () => {
  using _clock = fakeTimers();
  let known = false;
  const requests: string[] = [];
  const fetch = vi.spyOn(window, "fetch").mockImplementation(async (input, init) => {
    const { href, pathname } = new URL(String(input), window.location.href);
    if (pathname === "/workspace-feeds.json") {
      return known
        ? Response.json({ version: 1, origin: "https://feeds.test" })
        : new Response(null, { status: 500 });
    }
    requests.push(href);
    if (init?.method === "POST") return new Response(null, { status: 204 });
    return Response.json({ version: 1, candidates: [card] });
  });
  const storage = decisionStorageFixture();
  queueDecisionFeedback(storage, {
    version: 1,
    eventId: "waiting",
    cardId: decisionKey({ ...card, id: "other" }),
    scope: card.scope,
    kind: card.kind,
    type: "handled",
    at: 1,
  });
  try {
    await using screen = await render(<Queue storage={storage} />);
    await vi.waitFor(() => expect(screen.container.textContent).toBe("0 cards, 1 unsaved, true"));
    expect(requests).toEqual([]);
    known = true;
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    await vi.waitFor(() => expect(screen.container.textContent).toBe("1 cards, 0 unsaved, false"));
    expect(requests.toSorted()).toEqual([
      "https://feeds.test/decisions",
      "https://feeds.test/feedback",
    ]);
  } finally {
    fetch.mockRestore();
  }
});
