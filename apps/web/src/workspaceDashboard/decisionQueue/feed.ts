import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { readSpaceBody, sameOriginUrl } from "../spaceResources/resourceFetch";
import {
  decisionKinds,
  dismissReasons,
  type DecisionCandidate,
  type DecisionDisposition,
} from "./model";

const text = (length: number) => Schema.String.check(Schema.isMaxLength(length));
const id = text(256).check(Schema.isPattern(/^[^\u0000-\u001f\u007f]+$/));
const timestamp = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 8.64e15 }));
const score = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }));
const scope = Schema.Struct({ environmentId: id, projectId: id, threadId: id });
const option = Schema.Struct({ label: id, instruction: text(8_192).check(Schema.isMinLength(1)) });
const kind = Schema.Literals(decisionKinds);
const reason = Schema.Literals(dismissReasons);

const candidate = Schema.Struct({
  id,
  scope,
  source: Schema.Literals(["agent", "sweep"]),
  kind,
  owner: Schema.Literals(["agent", "personal"]),
  title: id,
  summary: Schema.optionalKey(text(4_096)),
  options: Schema.optionalKey(Schema.Array(option).check(Schema.isMaxLength(8))),
  threadAnchor: Schema.optionalKey(id),
  links: Schema.optionalKey(Schema.Array(text(2_048)).check(Schema.isMaxLength(8))),
  askedAt: timestamp,
  updatedAt: timestamp,
  score: Schema.optionalKey(score),
  draftText: Schema.optionalKey(text(8_192)),
  latestReplyAt: Schema.optionalKey(timestamp),
  stillOpenScore: Schema.optionalKey(score),
  resolvedAt: Schema.optionalKey(timestamp),
  snoozedUntil: Schema.optionalKey(timestamp),
  deadlineAt: Schema.optionalKey(timestamp),
  urgency: Schema.optionalKey(score),
  projectImportance: Schema.optionalKey(score),
  security: Schema.optionalKey(Schema.Boolean),
  money: Schema.optionalKey(Schema.Boolean),
});

const envelope = Schema.Struct({
  version: Schema.Literal(1),
  candidates: Schema.Array(Schema.Unknown).check(Schema.isMaxLength(256)),
  feedback: Schema.optionalKey(Schema.Array(Schema.Unknown)),
});
const decodeSaved = Schema.decodeUnknownOption(
  Schema.Struct({ result: Schema.Literals(["created", "unchanged"]) }),
);
const decodeFeed = Schema.decodeUnknownOption(envelope);
const decodeCandidate = Schema.decodeUnknownOption(candidate);

/** The feed's valid decisions, or null when it isn't a feed at all. */
export function parseDecisionFeed(input: unknown): readonly DecisionCandidate[] | null {
  const feed = Option.getOrNull(decodeFeed(input));
  if (!feed) return null;
  return feed.candidates.flatMap((entry) => {
    const parsed = Option.getOrNull(decodeCandidate(entry));
    return parsed && parsed.updatedAt >= parsed.askedAt && parsed.title.trim() ? [parsed] : [];
  });
}

const disposition = {
  eventId: id,
  cardId: text(1_600).check(Schema.isMinLength(1)),
  scope,
  kind,
  at: timestamp,
  identities: Schema.Array(text(10_240)).check(Schema.isMinLength(1), Schema.isMaxLength(2_560)),
};
const decodeDisposition = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({
      ...disposition,
      type: Schema.Literal("dismissed"),
      reason,
      note: Schema.optionalKey(text(1_024)),
    }),
    Schema.Struct({ ...disposition, type: Schema.Literal("handled") }),
    Schema.Struct({ ...disposition, type: Schema.Literal("snoozed"), until: timestamp }),
    Schema.Struct({ ...disposition, type: Schema.Literal("sent"), messageId: id, title: id }),
  ]),
);
export function parseDecisionDisposition(input: unknown): DecisionDisposition | null {
  return Option.getOrNull(decodeDisposition(input));
}

const restored = Schema.Struct({
  type: Schema.Literal("restored"),
  eventId: id,
  cardId: disposition.cardId,
  at: timestamp,
});
const decodeRestored = Schema.decodeUnknownOption(restored);

/** An answer from any device, or word that a hidden card was brought back. */
export type DecisionAnswer = DecisionDisposition | typeof restored.Type;

/** The latest answers to each card, from every device, in the order the feed got them. */
export function parseDecisionAnswers(input: unknown): readonly DecisionAnswer[] {
  const feed = Option.getOrNull(decodeFeed(input));
  return (feed?.feedback ?? []).flatMap((entry): readonly DecisionAnswer[] => {
    if (typeof entry !== "object" || entry === null || !("cardId" in entry)) return [];
    const answer =
      parseDecisionDisposition({ ...entry, identities: [entry.cardId] }) ??
      Option.getOrNull(decodeRestored(entry));
    return answer ? [answer] : [];
  });
}

/** An answer as the feed's owner receives it. */
export function decisionFeedback({ identities: _, ...item }: DecisionDisposition) {
  return { version: 1, ...item } as const;
}

export function restoredFeedback(
  { scope, cardId, kind }: DecisionDisposition,
  at: number,
  eventId: string,
) {
  return { version: 1, eventId, scope, cardId, kind, type: "restored", at } as const;
}

export type DecisionFeedback =
  | ReturnType<typeof decisionFeedback>
  | ReturnType<typeof restoredFeedback>;

const maxFeedBytes = 1024 * 1024;
const maxReceiptBytes = 64 * 1024;

const decodeReservation = Schema.decodeUnknownOption(
  Schema.Struct({ version: Schema.Literal(1), requestId: id }),
);
export async function reserveReply(
  path: string,
  origin: string | null,
  cardId: string,
  updatedAt: number,
  send: { text: string; clientRequestId: string; refusedId?: string },
) {
  const url = origin && sameOriginUrl(path, origin);
  if (!url) throw new Error("Couldn’t reach the decision server. Try again.");
  url.pathname = url.pathname.replace(/\/$/, "") + "/reserve";
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(send.text));
  const digest = Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const response = await fetch(url, {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      version: 1,
      cardId,
      updatedAt,
      digest,
      requestId: send.clientRequestId,
      refused: send.refusedId,
    }),
  });
  const body = await readSpaceBody(response, maxReceiptBytes);
  const value = body && Option.getOrNull(decodeReservation(JSON.parse(await body.text())));
  if (!value)
    throw new Error(
      response.status === 409
        ? "This decision changed or has a different reply. Check the chat before retrying."
        : "Couldn’t reserve this reply. Try again.",
    );
  return value.requestId;
}

export interface DecisionFeed {
  readonly candidates: readonly DecisionCandidate[];
  readonly answers: readonly DecisionAnswer[];
}

/** The feed's open decisions and answers, or null when it could not be read. */
export async function loadDecisionFeed(
  path: string | undefined,
  origin: string,
  signal: AbortSignal,
  request = fetch,
): Promise<DecisionFeed | null> {
  const url = path && sameOriginUrl(path, origin);
  if (!url) return null;

  try {
    const response = await request(url, {
      credentials: "same-origin",
      mode: "cors",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
    });
    const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (
      !response.ok ||
      response.status === 206 ||
      type !== "application/json" ||
      Number(response.headers.get("content-length")) > maxFeedBytes
    ) {
      await response.body?.cancel();
      return null;
    }

    const body = await readSpaceBody(response, maxFeedBytes);
    if (!body) return null;
    const json = new TextDecoder("utf-8", { fatal: true }).decode(await body.arrayBuffer());
    const feed: unknown = JSON.parse(json);
    const candidates = parseDecisionFeed(feed);
    return candidates && { candidates, answers: parseDecisionAnswers(feed) };
  } catch {
    return null;
  }
}

/** "refused" will never be accepted, "failed" might be later, and "offline" means nothing would be. */
export async function postDecisionFeedback(
  path: string | undefined,
  origin: string,
  item: DecisionFeedback,
  signal: AbortSignal,
  request = fetch,
): Promise<"saved" | "refused" | "failed" | "offline"> {
  const url = path && sameOriginUrl(path, origin);
  if (!url) return "refused";
  try {
    const response = await request(url, {
      method: "POST",
      credentials: "same-origin",
      mode: "cors",
      redirect: "error",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(item),
      signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
    });
    if (response.status === 204) return "saved";
    if (!response.ok) {
      await response.body?.cancel();
      if ([400, 409, 413, 415].includes(response.status)) return "refused";
      return [502, 503, 504].includes(response.status) ? "offline" : "failed";
    }
    // Something that isn't the feed, such as the app's own page, can also answer OK.
    const receipt = await readSpaceBody(response, maxReceiptBytes);
    return receipt && Option.isSome(decodeSaved(JSON.parse(await receipt.text())))
      ? "saved"
      : "failed";
  } catch (error) {
    return error instanceof SyntaxError ? "failed" : "offline";
  }
}
