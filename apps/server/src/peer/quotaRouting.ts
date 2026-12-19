import type { OrchestratorMcpQuotaIntent, ServerProvider } from "@t3tools/contracts";
import {
  quotaEvidence,
  quotaIdentity,
  quotaModel,
  type QuotaObservation,
} from "@t3tools/shared/usageLimits";
import { linkedSnapshotHash } from "./linkedSnapshotHash.ts";

type Exclusion = OrchestratorMcpQuotaIntent["exclusions"][number];

export const modelFamily = (model: string) => {
  const family = model.toLowerCase().split("/").at(-1)?.split(/[-.]/)[0];
  return family && !["auto", "default", "latest"].includes(family) ? family : "";
};

function pool(provider: ServerProvider, model: string) {
  const canonical = quotaModel(provider, model);
  if (provider.driver === "antigravity") return canonical.startsWith("gemini-") ? "gemini" : "3p";
  if (provider.driver === "claudeAgent")
    return canonical.match(/(?:^|-)(opus|sonnet|haiku)(?:-|$)/)?.[1] ?? canonical;
  if (provider.driver === "opencode") return canonical.split("/")[0];
  return canonical;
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
    const account = quotaEvidence(provider, null, now, observed?.(provider, null));
    for (const model of [null, ...provider.models.map((entry) => entry.slug)]) {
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
        ...(identity && {
          identity: identity[0],
          subscription: opaque(scope, provider.driver, identity),
        }),
        ...(model !== null && { pool: opaque(scope, provider.driver, pool(provider, model)) }),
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
    const here = local?.(provider, model);
    let resetAt = here?.resetAt ?? 0;
    let estimatedRetryAt = here?.estimatedRetryAt ?? 0;
    for (const exclusion of exclusions) {
      if (
        exclusion.driver !== provider.driver ||
        (exclusion.pool &&
          (model === null ||
            exclusion.pool !== opaque(scope, provider.driver, pool(provider, model))))
      )
        continue;
      if (
        identity &&
        exclusion.identity === identity[0] &&
        exclusion.subscription &&
        exclusion.subscription !== opaque(scope, provider.driver, identity)
      )
        continue;
      resetAt = Math.max(resetAt, exclusion.resetAt ?? 0);
      estimatedRetryAt = Math.max(estimatedRetryAt, exclusion.estimatedRetryAt ?? 0);
    }
    return { resetAt, estimatedRetryAt };
  };
}
