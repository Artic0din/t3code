import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  USAGE_CONTRACT_VERSION,
  UsageDay,
  type UsageSummary,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import type { EnvironmentUsageStatus } from "../state/usage";
import { pulseUsageGroups } from "./pulseUsage";

const home = "/fixture/codex";
const day = UsageDay.make("2026-12-10");
const summary: UsageSummary = {
  contractVersion: USAGE_CONTRACT_VERSION,
  readAt: "2026-12-10T22:00:00.000Z",
  timeZone: "UTC",
  sinceDay: day,
  untilDay: day,
  sources: [
    {
      fingerprint: {
        hostId: "fixture",
        provider: "codex",
        resolvedHomePath: home,
        volumeId: "disk",
      },
      status: "ok",
      scannedFiles: 1,
      skippedFiles: 0,
      malformedRecords: 0,
      distinctSessions: 1,
      message: null,
    },
  ],
  buckets: [
    {
      day,
      provider: "codex",
      model: "Example",
      sourcePath: home,
      costUsd: 4,
      costSource: "modelPriced",
      records: 1,
      unpricedRecords: 0,
      sessions: 1,
      cacheSavingsUsd: 0,
      totals: {
        uncachedInputTokens: 1,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 1,
        reasoningTokens: 0,
      },
    },
  ],
  pricing: { status: "fresh", source: "Fixture", fetchedAt: null, knownModels: 1 },
  scanDurationMs: 0,
};
const machine = (id: string, usage = summary): EnvironmentUsageStatus => ({
  environmentId: EnvironmentId.make(id),
  label: id,
  summary: usage,
  canReadDiagnostics: true,
  isPending: false,
  isConnected: true,
  pinned: false,
  accessRequests: [],
  error: null,
});
const provider = (id: string, homePath: string, enabled = true) => ({
  instanceId: ProviderInstanceId.make(id),
  driver: ProviderDriverKind.make("codex"),
  displayName: id,
  enabled,
  runtimePaths: { homePath, shadowHomePath: null },
});

it("attributes one scan when two environments read the same physical usage source", () => {
  const groups = pulseUsageGroups([machine("First"), machine("Second")], new Map());
  expect(groups.map(({ environment, models }) => [environment, models[0]?.costUsd])).toEqual([
    ["First", 4],
  ]);
});

it("keeps only new cells from a newer partial scan of the same source", () => {
  const newer = machine("Partial", {
    ...summary,
    readAt: "2026-12-11T00:00:00.000Z",
    sources: summary.sources.map((source) => ({ ...source, status: "partial" })),
    buckets: summary.buckets.flatMap((bucket) => [
      { ...bucket, costUsd: 10 },
      { ...bucket, day: UsageDay.make("2026-12-11"), costUsd: 2 },
    ]),
  });
  const groups = pulseUsageGroups([machine("Complete"), newer], new Map());
  expect(groups.map(({ environment, models }) => [environment, models[0]?.costUsd])).toEqual([
    ["Complete", 4],
    ["Partial", 2],
  ]);
});

it.each([
  { label: "a disabled account's home", sourcePath: home },
  { label: "a pathless bucket with multiple accounts", sourcePath: undefined },
])("uses an unknown account for $label", ({ sourcePath }) => {
  const env = machine("First", {
    ...summary,
    buckets: summary.buckets.map((bucket) => ({ ...bucket, sourcePath })),
  });
  expect(
    pulseUsageGroups(
      [env],
      new Map([
        [
          env.environmentId,
          [provider("Disabled", home, false), provider("Enabled", "/fixture/other")],
        ],
      ]),
    ).map(({ title }) => title),
  ).toEqual(["Codex · Unknown account"]);
});

it.each([
  { accounts: ["Team"], expected: [["Team", 6]] },
  {
    accounts: ["Team", "Personal"],
    expected: [
      ["Claude Code · Unknown account", 4],
      ["Claude Code · Unknown account 2", 2],
    ],
  },
])(
  "attributes path-aware usage when the accounts have no runtime paths ($accounts)",
  ({ accounts, expected }) => {
    const paths = [
      { path: "/fixture/claude", costUsd: 4 },
      { path: "/fixture/other-claude", costUsd: 2 },
    ];
    const env = machine("First", {
      ...summary,
      sources: paths.flatMap(({ path: resolvedHomePath }) =>
        summary.sources.map((source) => ({
          ...source,
          fingerprint: { ...source.fingerprint, provider: "claude", resolvedHomePath },
        })),
      ),
      buckets: paths.flatMap(({ path: sourcePath, costUsd }) =>
        summary.buckets.map((bucket) => ({
          ...bucket,
          provider: "claude",
          sourcePath,
          costUsd,
        })),
      ),
    });
    const providers = accounts.map((displayName) => ({
      instanceId: ProviderInstanceId.make(displayName),
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName,
      enabled: true,
    }));
    const groups = pulseUsageGroups([env], new Map([[env.environmentId, providers]]));
    expect(groups.map(({ title, models }) => [title, models[0]?.costUsd])).toEqual(expected);
  },
);
