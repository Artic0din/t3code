import type { OrchestratorMcpQuotaIntent, ServerProvider } from "@t3tools/contracts";
import {
  quotaEvidence,
  quotaIdentity,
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

export function exhaustedPools(
  providers: readonly ServerProvider[],
  scope: string,
  now: number,
  observed?: QuotaObservation,
) {
  const exclusions: Exclusion[] = [];
  for (const provider of providers) {
    const identity = quotaIdentity(provider);
    const subscription = identity && opaque(scope, provider.driver, identity);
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
      exclusions.push({
        driver: provider.driver,
        ...(identity && subscription && { identity: identity[0], subscription }),
        ...(model !== null && {
          pool: opaque(
            scope,
            provider.driver,
            provider.driver === "opencode" ? model : quotaPool(provider, model),
          ),
        }),
        ...evidence,
      });
    }
  }
  return exclusions;
}

export function linkedEvidence(
  exclusions: readonly Exclusion[],
  scope: string,
  local?: QuotaObservation,
): QuotaObservation {
  return (provider, model) => {
    const identity = quotaIdentity(provider);
    const subscription = identity && opaque(scope, provider.driver, identity);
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
        identity &&
        exclusion.identity === identity[0] &&
        exclusion.subscription &&
        exclusion.subscription !== subscription
      )
        continue;
      resetAt = Math.max(resetAt, exclusion.resetAt ?? 0);
      estimatedRetryAt = Math.max(estimatedRetryAt, exclusion.estimatedRetryAt ?? 0);
    }
    return { resetAt, estimatedRetryAt };
  };
}
