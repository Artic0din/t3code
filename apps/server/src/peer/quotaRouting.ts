import * as Schema from "effect/Schema";
import {
  MAX_QUOTA_EXCLUSIONS,
  type OrchestratorMcpQuotaIntent,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  quotaEvidence,
  quotaHeadroom,
  quotaModel,
  quotaPool,
  type QuotaObservation,
} from "@t3tools/shared/usageLimits";
import { linkedSnapshotHash } from "./linkedSnapshotHash.ts";

type Exclusion = OrchestratorMcpQuotaIntent["exclusions"][number];

export const modelFamily = (model: string) => {
  const family = model.toLowerCase().split("/").at(-1)?.split(/[-.]/)[0];
  return family && !["auto", "default", "latest"].includes(family) ? family : "";
};

// The sender's catalogue can omit a destination workspace's models. Include
// both named budgets and upstream-wide OpenCode pools even without a model.
function scopes(provider: ServerProvider) {
  const models = new Set<string>();
  for (const { slug } of provider.models) {
    if (provider.driver === "opencode") models.add(quotaPool(provider, slug));
    models.add(slug);
  }
  for (const window of provider.usageLimits?.windows ?? []) {
    for (const model of window.modelIds ?? []) models.add(model);
    if (provider.driver !== "opencode") continue;
    for (const id of window.providerIds ?? []) models.add(id + "/");
    if (window.id.startsWith("go_")) models.add("opencode-go/");
  }
  return models;
}

function opaque(scope: string, ...parts: unknown[]) {
  return linkedSnapshotHash(JSON.stringify(["quota-v1", scope, ...parts]));
}

const opaqueWorkspaceId = Schema.is(Schema.String.check(Schema.isUUID(4)));

// Codex account IDs and Claude organization IDs identify subscription workspaces.
// A profile, email or API key fingerprint cannot prove two subscriptions differ.
function peerSubscription(provider: ServerProvider, scope: string) {
  const { workspaceId } = provider.auth;
  if (
    (provider.driver === "codex" || provider.driver === "claudeAgent") &&
    opaqueWorkspaceId(workspaceId)
  )
    return opaque(scope, provider.driver, "workspace", workspaceId.toLowerCase());
  return undefined;
}

function addExclusion(pools: Map<string, Exclusion>, entry: Exclusion) {
  const key = [entry.driver, entry.pool, entry.subscription].join(":");
  const previous = pools.get(key);
  if (!previous) {
    pools.set(key, entry);
    return;
  }
  pools.set(key, {
    ...entry,
    ...((previous.resetAt ?? 0) > (entry.resetAt ?? 0) && { resetAt: previous.resetAt }),
    ...((previous.estimatedRetryAt ?? 0) > (entry.estimatedRetryAt ?? 0) && {
      estimatedRetryAt: previous.estimatedRetryAt,
    }),
    observedAt: Math.max(previous.observedAt ?? 0, entry.observedAt ?? 0),
  });
}

export function coalesceExclusions(exclusions: readonly Exclusion[]) {
  const pools = new Map<string, Exclusion>();
  for (const entry of exclusions) addExclusion(pools, entry);
  return [...pools.values()];
}

export function exhaustedPools(
  providers: readonly ServerProvider[],
  scope: string,
  now: number,
  observed?: QuotaObservation,
) {
  const exclusions = new Map<string, Exclusion>();
  for (const provider of providers) {
    const subscription = peerSubscription(provider, scope);
    const account = quotaEvidence(
      provider,
      null,
      now,
      provider.driver === "opencode" ? undefined : observed?.(provider, null),
    );
    for (const model of [null, ...scopes(provider)]) {
      const evidence =
        model === null ? account : quotaEvidence(provider, model, now, observed?.(provider, model));
      if (!evidence.resetAt && !evidence.estimatedRetryAt) continue;
      if (
        model !== null &&
        (account.resetAt ?? 0) >= (evidence.resetAt ?? 0) &&
        (account.estimatedRetryAt ?? 0) >= (evidence.estimatedRetryAt ?? 0)
      )
        continue;
      addExclusion(exclusions, {
        driver: provider.driver,
        ...(subscription && { subscription }),
        observedAt: now,
        ...(model !== null && {
          pool: opaque(
            scope,
            provider.driver,
            provider.driver === "opencode" ? model : quotaPool(provider, model),
          ),
        }),
        ...evidence,
      });
      if (exclusions.size > MAX_QUOTA_EXCLUSIONS) return undefined;
    }
  }
  return [...exclusions.values()];
}

export function linkedEvidence(
  exclusions: readonly Exclusion[],
  scope: string,
  local?: QuotaObservation,
): QuotaObservation {
  return (provider, model, now) => {
    const subscription = peerSubscription(provider, scope);
    const here = local?.(provider, model);
    let resetAt = here?.resetAt ?? 0;
    let estimatedRetryAt = here?.estimatedRetryAt ?? 0;
    const pool =
      model === null ? undefined : opaque(scope, provider.driver, quotaPool(provider, model));
    const exact =
      provider.driver === "opencode" && model !== null
        ? opaque(scope, provider.driver, quotaModel(provider, model))
        : undefined;
    for (const exclusion of exclusions) {
      if (
        exclusion.driver !== provider.driver ||
        (exclusion.pool && exclusion.pool !== pool && exclusion.pool !== exact)
      )
        continue;
      if (
        subscription &&
        exclusion.subscription &&
        (exclusion.subscription !== subscription ||
          (model !== null &&
            now !== undefined &&
            exclusion.observedAt !== undefined &&
            Date.parse(provider.usageLimits?.checkedAt ?? "") > exclusion.observedAt &&
            Date.parse(provider.usageLimits?.checkedAt ?? "") <= now &&
            quotaHeadroom(provider, model, now) > 0))
      )
        continue;
      resetAt = Math.max(resetAt, exclusion.resetAt ?? 0);
      estimatedRetryAt = Math.max(estimatedRetryAt, exclusion.estimatedRetryAt ?? 0);
    }
    return { resetAt, estimatedRetryAt };
  };
}

export function legacyTargetBlocked(
  exclusions: readonly Exclusion[],
  providers: readonly ServerProvider[],
  scope: string,
  driver: string | undefined,
  model: string,
) {
  if (!driver) return exclusions.length > 0;
  const matching = providers.filter((p) => p.driver === driver);
  return exclusions.some(
    (entry) =>
      entry.driver === driver &&
      (!entry.pool ||
        matching.some(
          (provider) =>
            entry.pool === opaque(scope, driver, quotaPool(provider, model)) ||
            (driver === "opencode" &&
              entry.pool === opaque(scope, driver, quotaModel(provider, model))),
        )),
  );
}
