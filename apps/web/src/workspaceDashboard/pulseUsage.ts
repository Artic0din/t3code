import {
  USAGE_CONTRACT_VERSION,
  type EnvironmentId,
  type ServerProvider,
  type UsageBucket,
} from "@t3tools/contracts";
import { mergeUsage, usageContributions } from "@t3tools/shared/usageMerge";

import { PROVIDER_PRESENTATION } from "../components/usage/usageProviders";
import type { EnvironmentUsageStatus } from "../state/usage";

type UsageProvider = Pick<
  ServerProvider,
  "instanceId" | "driver" | "enabled" | "displayName" | "runtimePaths"
>;

function normalizedPath(path: string) {
  const normalized = path.replaceAll("\\", "/").replace(/\/+$/, "");
  return /^[a-z]:\//i.test(normalized) ? normalized.toLowerCase() : normalized;
}

function providerOwnsPath(provider: UsageProvider, sourcePath: string) {
  return [provider.runtimePaths?.homePath, provider.runtimePaths?.shadowHomePath].some((path) => {
    if (!path) return false;
    const home = normalizedPath(path);
    return sourcePath === home || sourcePath.startsWith(home + "/");
  });
}

export function pulseUsageGroups(
  environments: ReadonlyArray<EnvironmentUsageStatus>,
  providersByEnvironment: ReadonlyMap<EnvironmentId, ReadonlyArray<UsageProvider>>,
) {
  const { contributions } = usageContributions(
    environments.flatMap(({ environmentId, label, summary }) =>
      summary === null ? [] : [{ environmentId, label, summary }],
    ),
    USAGE_CONTRACT_VERSION,
  );
  return contributions.flatMap(({ environment, buckets }) => {
    const { environmentId, label, summary } = environment;
    const providers = providersByEnvironment.get(environmentId) ?? [];
    const groups = new Map<string, { label: string; buckets: UsageBucket[] }>();
    const sourceCounts = new Map<UsageBucket["provider"], number>();
    for (const bucket of buckets) {
      const presentation = PROVIDER_PRESENTATION[bucket.provider];
      const candidates = providers.filter(
        (provider) => provider.driver === presentation.driverKind,
      );
      const sourcePath =
        bucket.sourcePath === undefined ? undefined : normalizedPath(bucket.sourcePath);
      const matching =
        sourcePath === undefined
          ? candidates
          : candidates.filter((provider) => providerOwnsPath(provider, sourcePath));
      const instance = matching.length === 1 && matching[0]?.enabled ? matching[0] : undefined;
      const key = JSON.stringify([
        bucket.provider,
        instance?.instanceId ?? null,
        instance === undefined ? sourcePath : null,
      ]);
      const existing = groups.get(key);
      if (existing) {
        existing.buckets.push(bucket);
        continue;
      }
      let title = instance?.displayName ?? instance?.instanceId;
      if (title === undefined) {
        const count = (sourceCounts.get(bucket.provider) ?? 0) + 1;
        sourceCounts.set(bucket.provider, count);
        title = `${presentation.label} · Unknown account${count > 1 ? ` ${count}` : ""}`;
      }
      groups.set(key, { label: title, buckets: [bucket] });
    }
    return [...groups].flatMap(([key, group]) => {
      const { models } = mergeUsage(
        [{ environmentId, label, summary: { ...summary, buckets: group.buckets } }],
        USAGE_CONTRACT_VERSION,
      );
      return models.length
        ? [
            {
              key: JSON.stringify([environmentId, key]),
              title: group.label,
              environment: label,
              models,
            },
          ]
        : [];
    });
  });
}
