import * as Schema from "effect/Schema";

export interface DecisionScope {
  readonly environmentId: string;
  readonly projectId: string;
  readonly threadId: string;
}

export const decisionKinds = [
  "decision",
  "review",
  "follow-up",
  "draft",
  "personal-action",
] as const;
export type DecisionKind = (typeof decisionKinds)[number];

export interface DecisionOption {
  readonly label: string;
  readonly instruction: string;
}

export interface DecisionCandidate {
  readonly id: string;
  readonly scope: DecisionScope;
  readonly source: "agent" | "sweep";
  readonly kind: DecisionKind;
  readonly owner: "agent" | "personal";
  readonly title: string;
  readonly summary?: string;
  readonly options?: readonly DecisionOption[];
  readonly threadAnchor?: string;
  readonly links?: readonly string[];
  readonly askedAt: number;
  readonly updatedAt: number;
  readonly score?: number;
  readonly draftText?: string;
  readonly latestReplyAt?: number;
  readonly stillOpenScore?: number;
  readonly resolvedAt?: number;
  readonly snoozedUntil?: number;
  readonly deadlineAt?: number;
  readonly urgency?: number;
  readonly projectImportance?: number;
  readonly security?: boolean;
  readonly money?: boolean;
}

export const dismissReasons = [
  "already-handled",
  "stale-suggestion",
  "not-relevant",
  "wrong-context",
] as const;
export type DismissReason = (typeof dismissReasons)[number];
export const dismissReasonLabels = {
  "already-handled": "Already handled",
  "stale-suggestion": "Stale suggestion",
  "not-relevant": "Not relevant",
  "wrong-context": "Wrong context",
} satisfies Record<DismissReason, string>;

interface DispositionBase {
  readonly eventId: string;
  readonly cardId: string;
  readonly scope: DecisionScope;
  readonly kind: DecisionKind;
  readonly identities: readonly string[];
  readonly at: number;
}

export type DecisionDisposition = DispositionBase &
  (
    | { readonly type: "dismissed"; readonly reason: DismissReason; readonly note?: string }
    | { readonly type: "snoozed"; readonly until: number }
    | { readonly type: "handled" }
    | { readonly type: "sent"; readonly messageId: string; readonly title: string }
  );

export interface DecisionHandoff {
  readonly scope: DecisionScope;
  readonly cardId: string;
  readonly clientRequestId: string;
  readonly text: string;
}

export type SendDecisionHandoff = (
  request: DecisionHandoff,
) => Promise<{ readonly messageId: string }>;

/** The host turned the message down, so a retry needs a new ID. */
export class HandoffRefused extends Schema.TaggedError<HandoffRefused>()("HandoffRefused", {
  message: Schema.String,
}) {}
export const isRefused = Schema.is(HandoffRefused);

interface CardBase {
  readonly key: string;
  readonly title: string;
  readonly scope: DecisionScope;
}

export type OpenDecisionCard = CardBase & {
  readonly status: "open";
  readonly candidate: DecisionCandidate;
  readonly identities: readonly string[];
  readonly rank: number;
};

export type DecisionCardView =
  | OpenDecisionCard
  | (CardBase & {
      readonly status: "sent";
      readonly receipt: Extract<DecisionDisposition, { type: "sent" }>;
    });

const hour = 60 * 60 * 1000;
const day = 24 * hour;
export const resolvedCutoffMs = 7 * day;
export const receiptDurationMs = 15 * 60 * 1000;
export const learningWindowMs = 30 * day;
const kindRank: Record<DecisionKind, number> = {
  decision: 25,
  review: 20,
  "follow-up": 15,
  draft: 10,
  "personal-action": 15,
};
const dismissWeight: Record<DismissReason, number> = {
  "already-handled": 0,
  "stale-suggestion": 1,
  "not-relevant": 2,
  "wrong-context": 2,
};

function ordered(first: string, second: string): number {
  return first === second ? 0 : first < second ? -1 : 1;
}

export function decisionKey({ scope, id }: DecisionCandidate): string {
  return JSON.stringify([scope.environmentId, scope.projectId, scope.threadId, id]);
}

/** The machine, project, chat and version of the decision a reply is written for. */
export function decisionRevision({ candidate }: OpenDecisionCard): string {
  return JSON.stringify([decisionKey(candidate), candidate.updatedAt]);
}

export function decisionAnchor(card: Pick<CardBase, "key">): string {
  return (
    "decision-" +
    Array.from(card.key, (character) => character.codePointAt(0)?.toString(16)).join("-")
  );
}

function projectKey({ environmentId, projectId }: DecisionScope): string {
  return JSON.stringify([environmentId, projectId]);
}

function linkIdentity(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    url.pathname = url.pathname.replace(/\/$/, "");
    url.searchParams.sort();
    return url.href;
  } catch {
    return null;
  }
}

function candidateIdentities(candidate: DecisionCandidate): string[] {
  const { scope, threadAnchor } = candidate;
  const identities = [decisionKey(candidate)];
  if (threadAnchor) {
    identities.push(
      JSON.stringify([
        scope.environmentId,
        scope.projectId,
        scope.threadId,
        "anchor",
        threadAnchor,
      ]),
    );
  }
  for (const link of candidate.links ?? []) {
    const canonical = linkIdentity(link);
    if (canonical) {
      identities.push(JSON.stringify([scope.environmentId, scope.projectId, "link", canonical]));
    }
  }
  return identities;
}

function meetsThreshold(candidate: DecisionCandidate): boolean {
  if (candidate.source === "agent") return true;
  const threshold = candidate.kind === "draft" ? (candidate.draftText?.trim() ? 0.45 : 0.65) : 0.55;
  return (candidate.score ?? 0) >= threshold;
}

export function overlaps(left: readonly string[], right: readonly string[]): boolean {
  return left.some((identity) => right.includes(identity));
}

function candidateContent(candidate: DecisionCandidate): string {
  return JSON.stringify([
    candidate.title,
    candidate.kind,
    candidate.owner,
    candidate.summary,
    candidate.options?.map(({ label, instruction }) => [label, instruction]),
    candidate.threadAnchor,
    candidate.links?.toSorted(ordered),
    candidate.askedAt,
    candidate.score,
    candidate.draftText,
    candidate.latestReplyAt,
    candidate.stillOpenScore,
    candidate.resolvedAt,
    candidate.snoozedUntil,
    candidate.deadlineAt,
    candidate.urgency,
    candidate.projectImportance,
    candidate.security,
    candidate.money,
  ]);
}

function chooseLatest(first: DecisionCandidate, second: DecisionCandidate): number {
  return (
    second.updatedAt - first.updatedAt ||
    Number(second.source === "agent") - Number(first.source === "agent") ||
    ordered(decisionKey(first), decisionKey(second)) ||
    ordered(candidateContent(first), candidateContent(second))
  );
}

function rank(
  candidate: DecisionCandidate,
  recentDismissals: readonly Extract<DecisionDisposition, { type: "dismissed" }>[],
  now: number,
): number {
  const deadline = (candidate.deadlineAt ?? Infinity) - now;
  const urgencyRank = deadline <= hour ? 16 : deadline <= day ? 10 : deadline <= 3 * day ? 5 : 0;
  const sameProject = projectKey(candidate.scope);
  const projectPenalty = recentDismissals.reduce(
    (total, item) =>
      total + (projectKey(item.scope) === sameProject ? dismissWeight[item.reason] : 0),
    0,
  );
  const kindPenalty = recentDismissals.reduce(
    (total, item) =>
      total +
      (item.scope.environmentId === candidate.scope.environmentId && item.kind === candidate.kind
        ? dismissWeight[item.reason]
        : 0),
    0,
  );
  return (
    kindRank[candidate.kind] +
    urgencyRank +
    12 * (candidate.urgency ?? 0) +
    10 * (candidate.projectImportance ?? 0) +
    (candidate.security ? 8 : 0) +
    (candidate.money ? 6 : 0) +
    (candidate.draftText?.trim() ? 5 : 0) -
    Math.min(8, projectPenalty) -
    Math.min(6, kindPenalty)
  );
}

function activeDisposition(item: DecisionDisposition, now: number): boolean {
  return item.type === "snoozed" ? item.until > now : item.at + resolvedCutoffMs > now;
}

export function buildDecisionQueue(
  candidates: readonly DecisionCandidate[] = [],
  history: readonly DecisionDisposition[] = [],
  now = Date.now(),
): readonly DecisionCardView[] {
  const newest = new Map<string, DecisionCandidate>();
  for (const candidate of candidates.toSorted(chooseLatest)) {
    const key = decisionKey(candidate);
    if (!newest.has(key)) newest.set(key, candidate);
  }

  type CandidateGroup = { candidates: DecisionCandidate[]; identities: Set<string> };
  const groups = new Set<CandidateGroup>();
  const groupByIdentity = new Map<string, CandidateGroup>();
  for (const candidate of newest.values()) {
    if (candidate.resolvedAt !== undefined && candidate.resolvedAt + resolvedCutoffMs <= now)
      continue;
    if (!meetsThreshold(candidate) && candidate.resolvedAt === undefined) continue;
    const identities = candidateIdentities(candidate);
    const connected = new Set(identities.flatMap((id) => groupByIdentity.get(id) ?? []));
    const group = { candidates: [candidate], identities: new Set(identities) };
    for (const prior of connected) {
      group.candidates.push(...prior.candidates);
      for (const id of prior.identities) group.identities.add(id);
      groups.delete(prior);
    }
    for (const id of group.identities) groupByIdentity.set(id, group);
    groups.add(group);
  }

  const dispositions = history.filter((item) => activeDisposition(item, now));
  const recentDismissals = history.filter(
    (item): item is Extract<DecisionDisposition, { type: "dismissed" }> =>
      item.type === "dismissed" && item.at + learningWindowMs > now,
  );
  const cards: OpenDecisionCard[] = [];
  for (const group of groups) {
    const [candidate] = group.candidates.toSorted(chooseLatest);
    if (!candidate) continue;
    const canonical = group.candidates.reduce((first, next) => {
      const order =
        Number(first.source === "agent") - Number(next.source === "agent") ||
        next.askedAt - first.askedAt ||
        ordered(decisionKey(next), decisionKey(first));
      return order < 0 ? next : first;
    });
    if (
      group.candidates.some(
        (member) =>
          member.resolvedAt !== undefined ||
          (member.snoozedUntil ?? 0) > now ||
          ((member.latestReplyAt ?? 0) > member.askedAt &&
            (member.stillOpenScore ?? 0) < 0.45 &&
            (member === candidate ||
              ((member.latestReplyAt ?? 0) > candidate.askedAt &&
                (member.latestReplyAt ?? 0) > (candidate.latestReplyAt ?? 0)))),
      )
    ) {
      continue;
    }
    const identities = [...group.identities].sort(ordered);
    if (dispositions.some((item) => overlaps(item.identities, identities))) continue;
    cards.push({
      status: "open",
      candidate,
      key: decisionKey(canonical),
      title: candidate.title,
      scope: candidate.scope,
      identities,
      rank: rank(candidate, recentDismissals, now),
    });
  }

  const receipts: DecisionCardView[] = [];
  for (const item of dispositions.toSorted(
    (left, right) => right.at - left.at || ordered(left.eventId, right.eventId),
  )) {
    if (
      item.type === "sent" &&
      item.at + receiptDurationMs > now &&
      !receipts.some(
        (card) => card.status === "sent" && overlaps(card.receipt.identities, item.identities),
      )
    ) {
      receipts.push({
        status: "sent",
        key: item.cardId,
        scope: item.scope,
        title: item.title,
        receipt: item,
      });
    }
  }
  return [
    ...cards.sort(
      (left, right) =>
        right.rank - left.rank ||
        right.candidate.updatedAt - left.candidate.updatedAt ||
        ordered(left.key, right.key),
    ),
    ...receipts,
  ];
}

export function nextDecisionWake(
  candidates: readonly DecisionCandidate[],
  history: readonly DecisionDisposition[],
  now: number,
): number {
  let wake = Infinity;
  const include = (at: number) => {
    if (at > now) wake = Math.min(wake, at);
  };
  for (const candidate of candidates) {
    if (candidate.resolvedAt !== undefined) include(candidate.resolvedAt + resolvedCutoffMs);
    if (candidate.snoozedUntil !== undefined) include(candidate.snoozedUntil);
    if (candidate.deadlineAt !== undefined) {
      include(candidate.deadlineAt - 3 * day);
      include(candidate.deadlineAt - day);
      include(candidate.deadlineAt - hour);
    }
  }
  for (const item of history) {
    if (item.type === "snoozed") include(item.until);
    else include(item.at + resolvedCutoffMs);
    if (item.type === "sent") include(item.at + receiptDurationMs);
    if (item.type === "dismissed") include(item.at + learningWindowMs);
  }
  return wake;
}
