import { describe, expect, it, vi } from "vite-plus/test";

import {
  decisionFeedback,
  loadDecisionFeed,
  parseDecisionAnswers,
  parseDecisionFeed,
  postDecisionFeedback,
  restoredFeedback,
} from "./feed";
import {
  decisionFixture,
  decisionStorageFixture,
  fixtureNow,
  fixtureScope,
} from "./fixtures.test-fixtures";
import {
  decisionHistoryPrefix,
  flushDecisionFeedback,
  mergeDecisionHistory,
  persistDecisionDisposition,
  queueDecisionFeedback,
  readDecisionHistory,
  restoreHiddenDecisions,
  waitingAnswers,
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

  it("requests an explicitly configured feed and reports unavailable data", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(fixture))
      .mockResolvedValueOnce(new Response("missing", { status: 404 }))
      .mockResolvedValueOnce(new Response("misconfigured"))
      .mockResolvedValueOnce(
        new Response(" ".repeat(1_048_577), { headers: { "content-type": "application/json" } }),
      )
      .mockRejectedValueOnce(new Error("offline"));
    expect(await loadDecisionFeed("/decisions.json", origin, signal, request)).toEqual({
      candidates: [candidate],
      answers: [],
    });
    expect(request.mock.calls[0]?.[0]?.toString()).toBe(origin + "/decisions.json");
    expect(request.mock.calls[0]?.[1]).toMatchObject({
      mode: "cors",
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

  const dismissed = {
    ...base,
    eventId: "dismissed",
    type: "dismissed",
    reason: "already-handled",
    note: "Handled offline",
  } satisfies DecisionDisposition;
  const sent = {
    ...base,
    eventId: "sent",
    type: "sent",
    messageId: "accepted-message",
    title: candidate.title,
  } satisfies DecisionDisposition;

  const saved = () => Response.json({ version: 1, result: "created" });

  it("sends everything the feed needs, and nothing when it isn't configured", async () => {
    const request = vi.fn<typeof fetch>().mockImplementation(async () => saved());
    await postDecisionFeedback(undefined, origin, decisionFeedback(sent), request);
    await postDecisionFeedback("//external.test/feedback", origin, decisionFeedback(sent), request);
    expect(request).not.toHaveBeenCalled();
    for (const item of [dismissed, sent]) {
      expect(await postDecisionFeedback("/feedback", origin, decisionFeedback(item), request)).toBe(
        "saved",
      );
      const { identities: _, ...event } = item;
      const [url, init] = request.mock.lastCall ?? [];
      expect(String(url)).toBe(origin + "/feedback");
      expect(init).toMatchObject({ method: "POST", mode: "cors", redirect: "error" });
      expect(JSON.parse(String(init?.body))).toEqual({ version: 1, ...event });
    }
  });

  it("keeps an unsent answer under the same event ID until the feed takes it", async () => {
    const storage = decisionStorageFixture();
    queueDecisionFeedback(storage, decisionFeedback(sent));
    queueDecisionFeedback(storage, decisionFeedback({ ...dismissed, at: fixtureNow + 1 }));
    const answers: (() => Promise<Response>)[] = [
      () => Promise.reject(new Error("offline")),
      async () => new Response(null, { status: 503 }),
      async () => new Response(null, { status: 403 }),
      // The wrong address, such as the app's own, can answer anything but the feed's receipt.
      async () => new Response(null, { status: 404 }),
      async () => new Response("<!doctype html>"),
      async () => saved(),
      async () => saved(),
    ];
    const sentIds: string[] = [];
    const request = vi.fn<typeof fetch>().mockImplementation(async (_, init) => {
      sentIds.push(JSON.parse(String(init?.body)).eventId);
      return answers.shift()!();
    });
    for (let poll = 0; poll < 7; poll++) {
      await flushDecisionFeedback(storage, "/feedback", origin, request);
    }
    expect(sentIds).toEqual(["sent", "sent", "sent", "sent", "sent", "sent", "dismissed"]);
    expect(storage.length).toBe(0);
  });

  it("counts an answer the feed doesn't have yet", () => {
    const storage = decisionStorageFixture();
    queueDecisionFeedback(storage, restoredFeedback(dismissed, fixtureNow + 5, "restored"));
    const elsewhere = parseDecisionAnswers({
      version: 1,
      candidates: [],
      feedback: [decisionFeedback(dismissed), restoredFeedback(dismissed, 1, "earlier")],
    });
    for (const answers of [
      [...elsewhere, ...waitingAnswers(storage)],
      [...waitingAnswers(storage), ...elsewhere],
    ]) {
      expect(mergeDecisionHistory([], answers)).toEqual([]);
    }
  });

  it("reports and drops an answer the feed will never accept", async () => {
    const storage = decisionStorageFixture();
    queueDecisionFeedback(storage, decisionFeedback(sent));
    queueDecisionFeedback(storage, decisionFeedback({ ...dismissed, at: fixtureNow + 1 }));
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response(null, { status: 400 }))
        .mockResolvedValueOnce(saved());
      await flushDecisionFeedback(storage, "/feedback", origin, request);
      expect(request).toHaveBeenCalledTimes(2);
      expect(report).toHaveBeenCalledOnce();
      expect(storage.length).toBe(0);
    } finally {
      report.mockRestore();
    }
  });

  it("applies answers given on another device, where the latest one wins", () => {
    const elsewhere = decisionFeedback(dismissed);
    const restored = restoredFeedback(dismissed, fixtureNow + 5, "restored");
    const read = (...feedback: unknown[]) =>
      parseDecisionAnswers({ version: 1, candidates: [], feedback });
    expect(read()).toEqual([]);
    expect(parseDecisionAnswers({ version: 1, candidates: [] })).toEqual([]);
    expect(read(elsewhere, { ...elsewhere, type: "approved" }, "x")).toEqual([dismissed]);

    const ids = (...args: Parameters<typeof mergeDecisionHistory>) =>
      mergeDecisionHistory(...args).map((item) => item.eventId);
    expect(ids([], read(elsewhere))).toEqual(["dismissed"]);
    expect(ids([dismissed], read(elsewhere))).toEqual(["dismissed"]);
    expect(ids([dismissed], read(restored))).toEqual([]);
    expect(ids([{ ...dismissed, at: fixtureNow + 9 }], read(restored))).toEqual(["dismissed"]);
    // A reply that went out can't be taken back, so its receipt stays.
    expect(ids([sent], read(restored))).toEqual(["sent"]);
  });
});
