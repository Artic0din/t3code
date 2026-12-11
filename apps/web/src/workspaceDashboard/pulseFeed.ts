import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { AsyncResult, Atom } from "effect/reactivity";

import { feedOrigin } from "./feedOrigin";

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
});

const pulseReport = Schema.Struct({
  version: Schema.Literal(1),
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

const pulseReportAtom = Atom.family((path: string) =>
  Atom.make(
    Effect.gen(function* () {
      if (!path) return null;
      const origin = yield* Effect.promise(feedOrigin);
      const url = URL.parse(path, origin);
      if (!url || url.origin !== origin || url.username || url.password) return null;
      const response = yield* HttpClient.get(url.href);
      if (response.status < 200 || response.status >= 300) return null;
      return readPulseReport(yield* response.json);
    }).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, {
        mode: "cors",
        redirect: "error",
        cache: "no-store",
      }),
      Effect.provide(FetchHttpClient.layer),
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
