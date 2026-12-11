import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

import { feedOrigin } from "./feedOrigin";
import { readSpaceBody } from "./spaceResources/resourceFetch";

const optionalMetadata = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(schema.pipe(Schema.catchDecoding(() => Effect.succeedNone)));
const timestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i),
  Schema.makeFilter((value) => Number.isFinite(Date.parse(value))),
);
const pulseSection = Schema.Literals([
  "phone",
  "ledger",
  "sites",
  "wallets",
  "subscriptions",
  "services",
  "gateway",
]);
export type PulseSection = typeof pulseSection.Type;

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const link = Schema.String.check(Schema.isPattern(/^https:\/\//i));
const phone = Schema.Struct({
  name: Schema.String,
  system: Schema.String,
  locked: Schema.Boolean,
  batteryPercent: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
  currentApp: Schema.optional(Schema.String),
  lastRun: Schema.optional(Schema.String),
});
const slot = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  device: Schema.String,
  state: Schema.Literals(["queued", "active", "recent"]),
  owner: Schema.optional(Schema.Struct({ environmentId: EnvironmentId, threadId: ThreadId })),
  updatedAt: optionalMetadata(timestamp),
});
const site = Schema.Struct({
  domain: Schema.String,
  visitors: count,
  pageviews: count,
  today: count,
  days: Schema.Array(count).check(Schema.isMinLength(7), Schema.isMaxLength(7)),
});
const wallet = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  low: Schema.Boolean,
  billingUrl: Schema.optional(link),
});
const subscription = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  billingUrl: Schema.optional(link),
});
const service = Schema.Struct({ name: Schema.String, healthy: Schema.Boolean });
const gateway = Schema.Struct({
  fingerprint: Schema.String.check(Schema.isPattern(/^[a-f0-9]{8}$/i)),
  machine: Schema.String,
  route: Schema.String,
  requests: count,
  cap: count,
  errors: count,
  models: optionalMetadata(
    Schema.Array(Schema.Struct({ model: Schema.NonEmptyString, requests: count })),
  ),
});

const pulseReport = Schema.Struct({
  version: Schema.Literal(1),
  updatedAt: optionalMetadata(timestamp),
  notConnected: optionalMetadata(Schema.Array(pulseSection)),
  phone: Schema.optional(phone),
  ledger: Schema.optional(Schema.Array(slot)),
  sites: Schema.optional(Schema.Array(site)),
  wallets: Schema.optional(Schema.Array(wallet)),
  subscriptions: Schema.optional(Schema.Array(subscription)),
  services: Schema.optional(Schema.Array(service)),
  gateway: Schema.optional(Schema.Array(gateway)),
});

export type PulseReport = typeof pulseReport.Type;
export function readPulseReport(input: unknown): PulseReport | null {
  return Option.getOrNull(Schema.decodeUnknownOption(pulseReport)(input));
}

export async function loadPulseReport(path: string, origin: string, signal: AbortSignal) {
  const url = URL.parse(path, origin);
  if (!url || url.origin !== origin || url.username || url.password) return null;
  const response = await fetch(url, { mode: "cors", redirect: "error", cache: "no-store", signal });
  const body = await readSpaceBody(response, 1024 * 1024);
  return body && readPulseReport(JSON.parse(await body.text()));
}

const pulseReportAtom = Atom.family((path: string) =>
  Atom.make(
    Effect.promise(async (signal) => {
      const origin = path ? await feedOrigin() : null;
      return origin === null ? null : loadPulseReport(path, origin, signal).catch(() => null);
    }).pipe(
      Effect.timeout("10 seconds"),
      Effect.orElseSucceed(() => null),
    ),
  ).pipe(Atom.withRefresh("60 seconds")),
);

export function usePulseReport(path: string | undefined) {
  const atom = pulseReportAtom(path ?? "");
  const result = useAtomValue(atom);
  return {
    loading: Boolean(path) && result._tag === "Initial",
    report: AsyncResult.getOrElse(result, () => null),
    refreshReport: useAtomRefresh(atom),
  };
}
