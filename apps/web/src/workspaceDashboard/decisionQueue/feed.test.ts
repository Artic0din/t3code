import { describe, expect, it, vi } from "vite-plus/test";

import {
  decisionFeedback,
  loadDecisionFeed,
  parseDecisionAnswers,
  parseDecisionFeed,
  postDecisionFeedback,
  restoredFeedback,
  reserveReply,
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
  withPendingAnswers,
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
  it("reserves a UTF-8 reply even when this browser lacks Web Crypto", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ version: 1, requestId: "shared" }));
    vi.stubGlobal("crypto", {});
    vi.stubGlobal("fetch", request);
    try {
      expect(
        await reserveReply("/decisions", origin, "card", 1, {
          text: "café",
          clientRequestId: "local",
        }),
      ).toBe("shared");
      expect(JSON.parse(String(request.mock.calls[0]![1]!.body))).toMatchObject({
        digest: "850f7dc43910ff890f8879c0ed26fe697c93a067ad93a7d50f466a7028a9bf4e",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sanitizes approved fields and skips malformed or unsupported candidates", () => {
    expect(parseDecisionFeed({ ...fixture, version: 2 })).toBeNull();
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
      .mockResolvedValueOnce(Response.json({ version: 1 }))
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
    for (let read = 0; read < 5; read++) {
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
    const other = { ...base, cardId: "other", eventId: "other", type: "handled" } as const;
    for (const item of [old, snoozed, sent, other]) persistDecisionDisposition(storage, item);
    expect(readDecisionHistory(storage).map((item) => item.eventId)).toEqual([
      "other",
      "sent",
      "long-snooze",
    ]);

    restoreHiddenDecisions(storage, new Set([base.cardId]));
    expect(readDecisionHistory(storage)).toEqual([other, sent]);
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
    await postDecisionFeedback(undefined, origin, decisionFeedback(sent), signal, request);
    await postDecisionFeedback(
      "//external.test/feedback",
      origin,
      decisionFeedback(sent),
      signal,
      request,
    );
    expect(request).not.toHaveBeenCalled();
    for (const item of [dismissed, sent]) {
      expect(
        await postDecisionFeedback("/feedback", origin, decisionFeedback(item), signal, request),
      ).toBe("saved");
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
      // The wrong address, such as the app's own, can answer anything but the feed's receipt.
      async () => new Response("<!doctype html>"),
      async () => new Response(" ".repeat(70_000) + '{"result":"created"}'),
      async () => saved(),
      async () => new Response(null, { status: 204 }),
    ];
    const sentIds: string[] = [];
    const request = vi.fn<typeof fetch>().mockImplementation(async (_, init) => {
      sentIds.push(JSON.parse(String(init?.body)).eventId);
      return answers.shift()!();
    });
    for (let poll = 0; poll < 5; poll++) {
      await flushDecisionFeedback(storage, "/feedback", origin, signal, request);
    }
    expect(sentIds).toEqual(["sent", "sent", "sent", "sent", "sent", "dismissed"]);
    expect(storage.length).toBe(0);
  });

  it("counts an answer the feed doesn't have yet", () => {
    const storage = decisionStorageFixture();
    queueDecisionFeedback(storage, restoredFeedback(dismissed, fixtureNow + 5, "restored"));
    const elsewhere = parseDecisionAnswers({
      version: 1,
      candidates: [],
      feedback: [restoredFeedback(dismissed, 1, "earlier"), decisionFeedback(dismissed)],
    });
    expect(mergeDecisionHistory([], elsewhere)).toEqual([dismissed]);
    expect(mergeDecisionHistory([], [...elsewhere, ...waitingAnswers(storage)])).toEqual([]);
  });

  it("doesn't replay an older refusal over a restore seen before its receipt", () => {
    const restore = restoredFeedback(dismissed, fixtureNow + 1, "restore");
    const other = { ...dismissed, eventId: "other", cardId: "other" };
    const waiting = [dismissed, other, restore];
    expect(withPendingAnswers([restore], waiting)).toEqual([restore, other]);
    const newer = { ...dismissed, eventId: "again", at: fixtureNow + 2 };
    expect(withPendingAnswers([restore], [...waiting, newer])).toEqual([restore, other, newer]);
  });

  it("keeps an answer that failed without holding up other cards' answers", async () => {
    const storage = decisionStorageFixture();
    const other = { ...dismissed, eventId: "other", cardId: "other", at: fixtureNow + 2 };
    queueDecisionFeedback(storage, decisionFeedback(dismissed));
    queueDecisionFeedback(storage, restoredFeedback(dismissed, fixtureNow + 1, "restored"));
    queueDecisionFeedback(storage, decisionFeedback(other));
    storage.setItem("t3.workspace.decision-feedback.v1.broken", "{");
    for (const [status, posted] of [
      // It may still get through, so what came after it on the same card has to wait.
      [401, ["dismissed", "other"]],
      [403, ["dismissed"]],
      [500, ["dismissed"]],
    ] as const) {
      const ids: string[] = [];
      const request = vi.fn<typeof fetch>().mockImplementation(async (_, init) => {
        const { eventId } = JSON.parse(String(init?.body));
        ids.push(eventId);
        return eventId === "dismissed" ? new Response(null, { status }) : saved();
      });
      const left = await flushDecisionFeedback(storage, "/feedback", origin, signal, request);
      expect(ids).toEqual(posted);
      expect(left).toEqual({ unsaved: 2, refused: [] });
    }
  });

  it("keeps an answer the feed will never accept until there is a newer one", async () => {
    const storage = decisionStorageFixture();
    const statuses: Record<string, number> = { dismissed: 400, snoozed: 409, restored: 200 };
    const request = vi
      .fn<typeof fetch>()
      .mockImplementation(async (_, init) =>
        Response.json(
          { version: 1, result: "created" },
          { status: statuses[JSON.parse(String(init?.body)).eventId] ?? 500 },
        ),
      );
    const flush = () => flushDecisionFeedback(storage, "/feedback", origin, signal, request);
    queueDecisionFeedback(storage, decisionFeedback(dismissed));
    queueDecisionFeedback(storage, decisionFeedback({ ...dismissed, eventId: "x", cardId: "x" }));
    expect(await flush()).toEqual({ unsaved: 1, refused: ["dismissed"] });
    const snoozed = { ...base, eventId: "snoozed", type: "snoozed", until: fixtureNow } as const;
    queueDecisionFeedback(storage, decisionFeedback({ ...snoozed, at: fixtureNow + 1 }));
    expect(await flush()).toEqual({ unsaved: 1, refused: ["snoozed"] });
    queueDecisionFeedback(storage, restoredFeedback(dismissed, fixtureNow + 2, "restored"));
    expect(await flush()).toEqual({ unsaved: 1, refused: [] });
    expect(waitingAnswers(storage)).toMatchObject([{ eventId: "x" }]);
  });

  it("applies answers given on another device, where the last one the feed got wins", () => {
    const elsewhere = decisionFeedback(dismissed);
    const restored = restoredFeedback(dismissed, fixtureNow - 5, "restored");
    const snoozed = { ...base, eventId: "snoozed", type: "snoozed", at: 1, until: 2 } as const;
    const read = (...feedback: unknown[]) =>
      parseDecisionAnswers({ version: 1, candidates: [], feedback });
    expect(read()).toEqual([]);
    expect(parseDecisionAnswers({ version: 1, candidates: [] })).toEqual([]);
    expect(read(elsewhere, { ...elsewhere, type: "approved" }, "x")).toEqual([dismissed]);

    const ids = (...args: Parameters<typeof mergeDecisionHistory>) =>
      mergeDecisionHistory(...args).map((item) => item.eventId);
    expect(ids([], read(elsewhere))).toEqual(["dismissed"]);
    expect(ids([dismissed], read())).toEqual(["dismissed"]);
    expect(ids([dismissed], read(elsewhere))).toEqual(["dismissed"]);
    // Clocks differ between devices, so a restore can look older than what it undoes.
    expect(ids([dismissed], read(elsewhere, restored))).toEqual([]);
    expect(ids([dismissed], read(restored))).toEqual([]);
    expect(ids([dismissed], read(restored, elsewhere))).toEqual(["dismissed"]);
    // A later snooze replaces a dismissal, so the card is back when the snooze ends.
    expect(ids([dismissed], read(decisionFeedback({ ...snoozed, identities: [] })))).toEqual([
      "snoozed",
    ]);
    // A reply that went out can't be taken back, so its receipt stays.
    expect(ids([sent], read(restored))).toEqual(["sent"]);
    expect(ids([], read(decisionFeedback(sent), elsewhere, restored))).toEqual(["sent"]);
  });
});
