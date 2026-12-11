import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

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
});
const decodeFeed = Schema.decodeUnknownOption(envelope);
const decodeCandidate = Schema.decodeUnknownOption(candidate);
export function parseDecisionFeed(input: unknown): readonly DecisionCandidate[] {
  const feed = Option.getOrNull(decodeFeed(input));
  if (!feed) return [];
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

function sameOriginUrl(path: string, origin: string): URL | null {
  if (!path.startsWith("/") || path.startsWith("//") || /[\\\u0000-\u0020\u007f]/.test(path)) {
    return null;
  }
  const url = URL.parse(path, origin);
  return url?.origin === origin && !url.hash ? url : null;
}

const maxFeedBytes = 1024 * 1024;

/** The feed's open decisions, or null when it could not be read. */
export async function loadDecisionFeed(
  path: string | undefined,
  origin: string,
  signal: AbortSignal,
  request = fetch,
): Promise<readonly DecisionCandidate[] | null> {
  const url = path && sameOriginUrl(path, origin);
  if (!url) return null;

  try {
    const response = await request(url, {
      credentials: "same-origin",
      mode: "same-origin",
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

    const reader = response.body?.getReader();
    if (!reader) return null;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let length = 0;
    let json = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > maxFeedBytes) return null;
        json += decoder.decode(value, { stream: true });
      }
      return parseDecisionFeed(JSON.parse(json + decoder.decode()));
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
  } catch {
    return null;
  }
}

export async function postDecisionFeedback(
  path: string | undefined,
  origin: string,
  item: DecisionDisposition,
  request = fetch,
): Promise<void> {
  const url = path && sameOriginUrl(path, origin);
  if (!url) return;
  const body = {
    version: 1,
    eventId: item.eventId,
    scope: item.scope,
    cardId: item.cardId,
    kind: item.kind,
    type: item.type,
    at: item.at,
    ...(item.type === "dismissed" ? { reason: item.reason } : {}),
    ...(item.type === "snoozed" ? { until: item.until } : {}),
  };
  try {
    const response = await request(url, {
      method: "POST",
      credentials: "same-origin",
      mode: "same-origin",
      redirect: "error",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8_000),
    });
    await response.body?.cancel();
  } catch {
    // The local record is authoritative. The configured provider is optional.
  }
}
