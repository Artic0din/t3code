import {
  USAGE_CONTRACT_VERSION,
  type EnvironmentId,
  type ServerProvider,
  type UsageBucket,
} from "@t3tools/contracts";
import {
  isCompatibleUsageContractVersion,
  mergeUsage,
  sourceIdentity,
  type EnvironmentUsage,
} from "@t3tools/shared/usageMerge";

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

function usageCell(bucket: UsageBucket) {
  return JSON.stringify([bucket.day, bucket.hourStart ?? null, bucket.provider, bucket.model]);
}

function attributedUsage(environments: ReadonlyArray<EnvironmentUsage>) {
  const scans = environments
    .toSorted(
      (a, b) =>
        (Date.parse(b.summary.readAt) || 0) - (Date.parse(a.summary.readAt) || 0) ||
        a.environmentId.localeCompare(b.environmentId),
    )
    .flatMap((environment) =>
      environment.summary.sources.map((source) => ({ environment, source })),
    );
  const identity = sourceIdentity(scans.map(({ source }) => source.fingerprint));
  const owners = new Map<string, (typeof scans)[number]>();
  for (const status of ["ok", "partial", "failed"] as const) {
    for (const scan of scans) {
      if (scan.source.status !== status) continue;
      const key = identity(scan.source.fingerprint);
      if (!owners.has(key)) owners.set(key, scan);
    }
  }

  const sourceBuckets = ({ environment, source }: (typeof scans)[number]) => {
    const { provider, resolvedHomePath } = source.fingerprint;
    const allowPathless =
      environment.summary.sources.filter((candidate) => candidate.fingerprint.provider === provider)
        .length === 1;
    return environment.summary.buckets.filter(
      (bucket) =>
        bucket.provider === provider &&
        (bucket.sourcePath === resolvedHomePath ||
          (bucket.sourcePath === undefined && allowPathless)),
    );
  };

  // Newer partial scans can fill gaps in a complete scan of the same source and model filter.
  const seen = new Map<string, Set<string>>();
  const supplemental = new Map<EnvironmentUsage, Set<UsageBucket>>();
  for (const scan of scans) {
    if (scan.source.status !== "partial") continue;
    const key = identity(scan.source.fingerprint);
    const owner = owners.get(key);
    if (
      owner?.source.status !== "ok" ||
      Date.parse(scan.environment.summary.readAt) <= Date.parse(owner.environment.summary.readAt) ||
      JSON.stringify(scan.environment.summary.modelFilter) !==
        JSON.stringify(owner.environment.summary.modelFilter)
    )
      continue;
    const cells = seen.get(key) ?? new Set(sourceBuckets(owner).map(usageCell));
    seen.set(key, cells);
    for (const bucket of sourceBuckets(scan)) {
      const cell = usageCell(bucket);
      if (cells.has(cell)) continue;
      cells.add(cell);
      const buckets = supplemental.get(scan.environment) ?? new Set<UsageBucket>();
      buckets.add(bucket);
      supplemental.set(scan.environment, buckets);
    }
  }

  return environments.map((environment) => {
    const ownedProviders = new Set<UsageBucket["provider"]>();
    const ownedPaths = new Set<string>();
    for (const source of environment.summary.sources) {
      const owner = owners.get(identity(source.fingerprint));
      if (owner?.environment !== environment || owner.source !== source) continue;
      const { provider, resolvedHomePath } = source.fingerprint;
      ownedProviders.add(provider);
      ownedPaths.add(`${provider}\u0000${resolvedHomePath}`);
    }
    const extra = supplemental.get(environment);
    const buckets = environment.summary.buckets.filter(
      (bucket) =>
        extra?.has(bucket) ||
        (bucket.sourcePath === undefined
          ? ownedProviders.has(bucket.provider)
          : ownedPaths.has(`${bucket.provider}\u0000${bucket.sourcePath}`)),
    );
    return { environment, buckets };
  });
}

export function pulseUsageGroups(
  environments: ReadonlyArray<EnvironmentUsageStatus>,
  providersByEnvironment: ReadonlyMap<EnvironmentId, ReadonlyArray<UsageProvider>>,
) {
  const scans = environments.flatMap(({ environmentId, label, summary }) =>
    summary !== null &&
    isCompatibleUsageContractVersion(summary.contractVersion, USAGE_CONTRACT_VERSION)
      ? [{ environmentId, label, summary }]
      : [],
  );
  return attributedUsage(scans).flatMap(({ environment, buckets }) => {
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
        sourcePath === undefined ||
        !candidates.some((provider) => provider.runtimePaths !== undefined)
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
