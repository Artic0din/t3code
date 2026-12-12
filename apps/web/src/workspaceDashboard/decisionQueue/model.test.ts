import { describe, expect, it } from "vite-plus/test";

import { decisionFixture, fixtureNow, fixtureScope } from "./fixtures.test-fixtures";
import {
  buildDecisionQueue,
  decisionAnchor,
  decisionKey,
  nextDecisionWake,
  receiptDurationMs,
  resolvedCutoffMs,
  type DecisionDisposition,
  type OpenDecisionCard,
} from "./model";

const now = fixtureNow;
const link = "https://example.test/review/12";
const baseline = decisionFixture();

function openCard(candidates = [baseline]): OpenDecisionCard {
  const [card] = buildDecisionQueue(candidates, [], now);
  if (card?.status !== "open") throw new Error("Expected an open card");
  return card;
}

const dismissed = {
  type: "dismissed",
  eventId: "first-dismissal",
  cardId: decisionKey(baseline),
  scope: fixtureScope,
  kind: "decision",
  identities: [decisionKey(baseline)],
  reason: "wrong-context",
  note: "Handled offline",
  at: now,
} satisfies DecisionDisposition;

describe("decision queue", () => {
  it("returns no cards without an optional feed", () => {
    expect(buildDecisionQueue()).toEqual([]);
  });

  it.each([
    ["draft", undefined, 0.649, false],
    ["draft", undefined, 0.65, true],
    ["draft", "Ready to send", 0.449, false],
    ["draft", "Ready to send", 0.45, true],
    ["draft", "  ", 0.45, false],
    ["review", undefined, 0.549, false],
    ["review", undefined, 0.55, true],
  ] as const)("D20: gates swept %s with draft %s and score %s", (kind, draftText, score, shown) => {
    const candidate = decisionFixture({
      kind,
      source: "sweep",
      score,
      ...(draftText === undefined ? {} : { draftText }),
    });
    expect(buildDecisionQueue([candidate], [], now)).toHaveLength(Number(shown));
  });

  it("D20: requires a fresh open score for a later reply even on an explicit card", () => {
    const later = decisionFixture({ latestReplyAt: now, stillOpenScore: 0.449 });
    expect(buildDecisionQueue([later], [], now)).toEqual([]);
    expect(buildDecisionQueue([{ ...later, stillOpenScore: 0.45 }], [], now)).toHaveLength(1);
    expect(
      buildDecisionQueue([{ ...baseline, latestReplyAt: baseline.askedAt }], [], now),
    ).toHaveLength(1);
  });

  it("keeps unrelated questions with one PR link independent", () => {
    const a = decisionFixture({ links: [link] });
    const b = decisionFixture({
      id: "different",
      scope: { ...fixtureScope, threadId: "b" },
      links: [link],
    });
    expect(buildDecisionQueue([a, b], [], now)).toHaveLength(2);
    expect(buildDecisionQueue([{ ...a, resolvedAt: now }, b], [], now).map((c) => c.key)).toEqual([
      decisionKey(b),
    ]);
  });

  it("D18: keeps one stable card across updates and overlapping sweep aliases in any input order", () => {
    const first = decisionFixture({ threadAnchor: "original", links: [link] });
    const updated = { ...first, title: "Choose an updated cover", updatedAt: now - 20 };
    const alias = decisionFixture({
      threadAnchor: "original",
      id: "sweep-alias",
      source: "sweep",
      score: 0.8,
      links: [link + "/"],
      title: "Choose the final cover",
      updatedAt: now,
    });
    const card = openCard([first, updated, alias]);
    expect(card.title).toBe(alias.title);
    expect(card.scope.threadId).toBe(first.scope.threadId);
    expect(card.key).toBe(openCard([first]).key);
    expect(buildDecisionQueue([alias, updated, first], [], now)).toEqual([card]);
    expect(decisionAnchor(card)).toBe(decisionAnchor(openCard([first])));
  });

  it("D18: scopes repeated IDs and thread anchors, and scopes shared links to the owning project", () => {
    const first = decisionFixture({ threadAnchor: "message-1", links: [link] });
    const independent = [
      decisionFixture({ id: "another-ask" }),
      { ...first, scope: { ...fixtureScope, environmentId: "different-host" } },
      { ...first, scope: { ...fixtureScope, projectId: "different-project" } },
      { ...first, scope: { ...fixtureScope, threadId: "other-thread" }, links: [] },
    ];
    const sameMessage = { ...first, id: "message-alias", links: [] };
    expect(buildDecisionQueue([first, sameMessage, ...independent], [], now)).toHaveLength(5);
  });

  it("D19: suppresses overlap with a resolved feed item for exactly seven days", () => {
    const older = decisionFixture({ threadAnchor: "shared", links: [link], resolvedAt: now });
    const newer = decisionFixture({
      id: "new-alias",
      threadAnchor: "shared",
      links: [link],
      updatedAt: now + 100,
    });
    expect(buildDecisionQueue([older, newer], [], now + resolvedCutoffMs - 1)).toEqual([]);
    expect(buildDecisionQueue([older, newer], [], now + resolvedCutoffMs)).toMatchObject([
      { candidate: { id: "new-alias" } },
    ]);
  });

  it("D19: keeps a reworded candidate dismissed until the seven-day boundary including aliases", () => {
    const original = decisionFixture({ threadAnchor: "shared", links: [link] });
    const alias = decisionFixture({
      id: "reworded",
      threadAnchor: "shared",
      title: "Review another phrasing",
      links: [link],
    });
    const history = [{ ...dismissed, identities: openCard([original]).identities }];
    expect(buildDecisionQueue([alias], history, now + resolvedCutoffMs - 1)).toEqual([]);
    expect(buildDecisionQueue([alias], history, now + resolvedCutoffMs)).toHaveLength(1);
  });

  it("D9: wakes exactly when a snooze ends", () => {
    const { eventId, cardId, scope, kind, identities, at } = dismissed;
    const until = now + 2_100;
    const snoozed = {
      type: "snoozed",
      eventId,
      cardId,
      scope,
      kind,
      identities,
      at,
      until,
    } as const;
    expect(buildDecisionQueue([baseline], [snoozed], until - 1)).toEqual([]);
    expect(nextDecisionWake([baseline], [snoozed], now)).toBe(until);
    expect(buildDecisionQueue([baseline], [snoozed], until)).toHaveLength(1);
  });

  it("D19: keeps a sent receipt when the feed drops the card and still suppresses the ask after the receipt clears", () => {
    const sent = {
      ...dismissed,
      type: "sent",
      title: "Choose a cover layout",
      messageId: "accepted-message-id",
    } satisfies DecisionDisposition;
    expect(buildDecisionQueue([], [sent], now)).toMatchObject([
      { key: sent.cardId, status: "sent" },
    ]);
    expect(buildDecisionQueue([baseline], [sent], now + receiptDurationMs)).toEqual([]);
  });

  it("D13, D21: ranks by explicit signals and caps learning within the environment", () => {
    const urgent = decisionFixture({ id: "deadline", deadlineAt: now + 60_000, money: true });
    expect(buildDecisionQueue([baseline, urgent], [], now).map((card) => card.key)).toEqual([
      decisionKey(urgent),
      decisionKey(baseline),
    ]);
    const history = Array.from({ length: 100 }, (_, index) => ({
      ...dismissed,
      eventId: "different-dismissal-" + index,
      identities: ["unrelated-card-" + index],
    }));
    expect(buildDecisionQueue([baseline], history, now)).toMatchObject([{ rank: 11 }]);
    const anotherEnvironment = {
      ...baseline,
      scope: { ...fixtureScope, environmentId: "another" },
    };
    expect(buildDecisionQueue([anotherEnvironment], history, now)).toMatchObject([{ rank: 25 }]);
  });

  it.each(["dismissed", "handled"] as const)(
    "D19: a %s card stays gone for seven days, then comes back if it is still open",
    (type) => {
      const { reason: _, note: __, ...base } = dismissed;
      const item: DecisionDisposition =
        type === "dismissed" ? dismissed : { ...base, type: "handled" };
      expect(buildDecisionQueue([baseline], [item], now + resolvedCutoffMs - 1)).toEqual([]);
      expect(buildDecisionQueue([baseline], [item], now + resolvedCutoffMs)).toHaveLength(1);
    },
  );

  it.each([
    ["wrong-context", 100, 14],
    ["not-relevant", 1, 4],
    ["stale-suggestion", 100, 14],
    ["already-handled", 100, 0],
  ] as const)("D13: %s chosen %s times costs a card %s points", (reason, times, cost) => {
    const history = Array.from({ length: times }, (_, index) => ({
      ...dismissed,
      reason,
      eventId: "dismissal-" + index,
      identities: ["another-card-" + index],
    }));
    const [plain] = buildDecisionQueue([baseline], [], now);
    const [nudged] = buildDecisionQueue([baseline], history, now);
    if (plain?.status !== "open" || nudged?.status !== "open") throw new Error("Expected cards");
    expect(plain.rank - nudged.rank).toBe(cost);
  });

  it("D13: a nudge never hides a card", () => {
    const history = Array.from({ length: 100 }, (_, index) => ({
      ...dismissed,
      eventId: "dismissal-" + index,
      identities: ["another-card-" + index],
    }));
    const weakest = decisionFixture({ kind: "draft", source: "sweep", score: 0.65 });
    expect(buildDecisionQueue([weakest], history, now)).toHaveLength(1);
  });

  it("D18, D20, D21: shows a feed with an agent ask and a swept personal one, agent ask first", () => {
    const swept = decisionFixture({
      id: "sweep:thread:message-2",
      source: "sweep",
      kind: "follow-up",
      owner: "personal",
      score: 0.7,
      stillOpenScore: 0.8,
      askedAt: now - 59_999,
      updatedAt: now - 59_999,
    });
    const asked = decisionFixture({ threadAnchor: "message-1", links: [link] });
    const cards = buildDecisionQueue([swept, asked], [], now);
    expect(cards.map((card) => card.key)).toEqual([decisionKey(asked), decisionKey(swept)]);
    expect(cards.map((card) => card.key)).toContain(
      JSON.stringify([...Object.values(fixtureScope), "sweep:thread:message-2"]),
    );
  });

  it("D18: a swept copy of an agent's ask joins the agent's card", () => {
    const asked = decisionFixture({ threadAnchor: "message-1" });
    const swept = decisionFixture({
      id: "sweep:copy",
      source: "sweep",
      score: 0.9,
      threadAnchor: "message-1",
      title: "Another wording",
    });
    expect(buildDecisionQueue([asked, swept], [], now).map((card) => card.key)).toEqual([
      decisionKey(asked),
    ]);
  });
});
