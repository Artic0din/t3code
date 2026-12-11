import { describe, expect, it, vi } from "vite-plus/test";

import { loadDecisionFeed, parseDecisionFeed, postDecisionFeedback } from "./feed";
import {
  decisionFixture,
  decisionStorageFixture,
  fixtureNow,
  fixtureScope,
} from "./fixtures.test-fixtures";
import {
  decisionHistoryPrefix,
  persistDecisionDisposition,
  readDecisionHistory,
  restoreHiddenDecisions,
} from "./history";
import { decisionKey, dismissReasons, type DecisionDisposition } from "./model";

const candidate = decisionFixture();
const fixture = { version: 1, candidates: [candidate] };
const origin = "https://workspace.example.test";
const signal = new AbortController().signal;

describe("decision feed", () => {
  it("sanitizes approved fields and skips malformed or unsupported candidates", () => {
    expect(parseDecisionFeed({ ...fixture, version: 2 })).toEqual([]);
    expect(
      parseDecisionFeed({
        ...fixture,
        candidates: [
          { ...candidate, rawConversation: "do not copy" },
          { ...candidate, kind: "approval" },
          { ...candidate, score: 1.01 },
          { ...candidate, scope: { projectId: "mine" } },
        ],
      }),
    ).toEqual([candidate]);
  });

  it("does not fetch a missing feed, a different origin or an invalid app-relative URL", async () => {
    const request = vi.fn<typeof fetch>();
    for (const path of [
      undefined,
      "//private.test/feed",
      "https://private.test/feed",
      "/\\private.test/feed",
      "/feed#section",
    ]) {
      expect(await loadDecisionFeed(path, origin, signal, request)).toBeNull();
    }
    expect(request).not.toHaveBeenCalled();
  });

  it("requests an explicitly configured same-origin feed and reports unavailable data", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(fixture))
      .mockResolvedValueOnce(new Response("missing", { status: 404 }))
      .mockResolvedValueOnce(new Response("misconfigured"))
      .mockResolvedValueOnce(
        new Response(" ".repeat(1_048_577), { headers: { "content-type": "application/json" } }),
      )
      .mockRejectedValueOnce(new Error("offline"));
    expect(await loadDecisionFeed("/decisions.json", origin, signal, request)).toEqual([candidate]);
    expect(request.mock.calls[0]?.[0]?.toString()).toBe(origin + "/decisions.json");
    expect(request.mock.calls[0]?.[1]).toMatchObject({
      mode: "same-origin",
      redirect: "error",
      cache: "no-store",
    });
    for (let read = 0; read < 4; read++) {
      expect(await loadDecisionFeed("/decisions.json", origin, signal, request)).toBeNull();
    }
  });
});

describe("disposition history", () => {
  const base = {
    cardId: decisionKey(candidate),
    scope: fixtureScope,
    kind: "decision",
    at: fixtureNow,
    identities: [decisionKey(candidate)],
  } as const;

  it("restores hidden decisions, keeps receipts and drops records past the learning window", () => {
    const storage = decisionStorageFixture();
    const month = 31 * 24 * 60 * 60 * 1000;
    const old = { ...base, eventId: "old", type: "handled", at: fixtureNow - month } as const;
    const snoozed = {
      ...base,
      eventId: "long-snooze",
      type: "snoozed",
      at: fixtureNow - month,
      until: fixtureNow + 1,
    } as const;
    const sent = { ...base, eventId: "sent", type: "sent", messageId: "m", title: "t" } as const;
    for (const item of [old, snoozed, sent]) persistDecisionDisposition(storage, item);
    expect(readDecisionHistory(storage).map((item) => item.eventId)).toEqual([
      "sent",
      "long-snooze",
    ]);

    restoreHiddenDecisions(storage);
    expect(readDecisionHistory(storage)).toEqual([sent]);
  });

  it("reads all four dismissal reasons and notes back from durable records", () => {
    const storage = decisionStorageFixture();
    const items = dismissReasons.map(
      (reason) =>
        ({
          ...base,
          eventId: reason,
          type: "dismissed",
          reason,
          note: "Handled offline",
        }) as const,
    );
    for (const item of items) persistDecisionDisposition(storage, item);
    storage.setItem(decisionHistoryPrefix + "broken", "{");
    expect(readDecisionHistory(storage)).toHaveLength(4);
    expect(readDecisionHistory(storage)).toEqual(expect.arrayContaining(items));
  });

  it("stores a receipt without the reply contents", () => {
    const storage = decisionStorageFixture();
    const receipt = {
      ...base,
      eventId: "handoff",
      type: "sent",
      title: candidate.title,
      messageId: "accepted-message",
    } satisfies DecisionDisposition;
    persistDecisionDisposition(storage, receipt);
    expect(readDecisionHistory(storage)).toEqual([receipt]);
    expect(storage.getItem(decisionHistoryPrefix + "handoff")).not.toContain(
      candidate.options?.[0]?.instruction,
    );
  });

  it("sends only metadata when same-origin feedback is explicitly configured", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    const item = {
      ...base,
      eventId: "private-note",
      type: "dismissed",
      reason: "already-handled",
      note: "private note",
    } satisfies DecisionDisposition;
    await postDecisionFeedback(undefined, origin, item, request);
    await postDecisionFeedback("//external.test/feedback", origin, item, request);
    expect(request).not.toHaveBeenCalled();
    await postDecisionFeedback("/feedback", origin, item, request);
    expect(request.mock.calls[0]?.[0]?.toString()).toBe(origin + "/feedback");
    expect(request.mock.calls[0]?.[1]).toMatchObject({ method: "POST", redirect: "error" });
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual({
      version: 1,
      eventId: item.eventId,
      scope: item.scope,
      cardId: item.cardId,
      kind: item.kind,
      type: "dismissed",
      at: item.at,
      reason: item.reason,
    });
  });
});
