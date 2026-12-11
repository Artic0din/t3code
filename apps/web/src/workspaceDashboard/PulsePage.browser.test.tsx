import { expect, it, vi } from "vite-plus/test";
import { fakeTimers, render } from "../../test/render";
import { PulsePage } from "./PulsePage";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  UsageDay,
  ThreadId,
  type DeviceServiceState,
  type ServerProvider,
  type UsageSummary,
} from "@t3tools/contracts";
import type { EnvironmentPresentation } from "../state/environments";
import type { PulseReportData } from "./pulseReportData";

type FixtureEnvironment = Pick<
  EnvironmentPresentation,
  "label" | "environmentId" | "serverConfig"
> & {
  connection: Pick<EnvironmentPresentation["connection"], "phase">;
};

type FixtureProvider = Pick<
  ServerProvider,
  "instanceId" | "driver" | "enabled" | "displayName" | "runtimePaths"
>;

const scenario = vi.hoisted(() => ({
  refresh: vi.fn(),
  partial: false,
  hasUsageSource: true,
  error: "",
  loadingReport: false,
  report: null as PulseReportData | null,
  environments: [] as ReadonlyArray<FixtureEnvironment>,
  deviceState: null as DeviceServiceState | null,
  nativeUsage: null as UsageSummary | null,
  providers: new Map<EnvironmentId, ReadonlyArray<FixtureProvider>>(),
  refreshReport: vi.fn(),
  list: vi.fn(),
}));

vi.mock("../state/environments", () => ({
  useEnvironments: () => ({ environments: scenario.environments }),
  useEnvironmentProviders: () => scenario.providers,
}));
vi.mock("../state/device", async () => {
  setup();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const noProbe = Atom.make(AsyncResult.initial());
  return {
    deviceEnvironment: { state: () => Atom.make(AsyncResult.success(scenario.deviceState)) },
    deviceHostProbeAtom: () => noProbe,
    NO_DEVICE_PROBE_ATOM: noProbe,
    useDeviceState: () => ({
      state: scenario.deviceState,
      loaded: scenario.deviceState !== null,
      error: null,
    }),
  };
});
vi.mock("./pulseFeed", () => ({
  usePulseReport: () => ({
    report: scenario.report,
    loading: scenario.loadingReport,
    refreshReport: scenario.refreshReport,
  }),
}));
vi.mock("../state/pullRequests", () => ({
  usePullRequestHostList: (targets: unknown) =>
    scenario.list(targets) ?? {
      data: null,
      error: null,
      failed: [],
      isPending: false,
      observations: [],
      refresh: vi.fn(),
    },
}));
vi.mock("../state/usage", () => ({
  useUsage: () => ({
    selectedEnvironments: [
      {
        environmentId: "a",
        label: "First",
        summary: scenario.nativeUsage ?? {
          buckets: [],
          sources: scenario.hasUsageSource ? [{ status: "ok" }] : [],
        },
        error: null,
      },
      {
        environmentId: "b",
        label: "Second",
        summary: scenario.partial || scenario.error ? null : { buckets: [], sources: [] },
        error: scenario.error || null,
      },
    ],
    isPending: false,
    isPartial: scenario.partial,
    refresh: scenario.refresh,
    merged: {
      costQuality: { unpricedShare: 1 },
      costUsd: 0,
      totalTokens: 42,
      models: [
        {
          provider: "provider",
          model: "model",
          records: 1,
          unpricedRecords: 1,
          totalTokens: 42,
          costUsd: 0,
          costShare: 0,
        },
      ],
    },
  }),
}));

function setup() {
  scenario.report = null;
  scenario.loadingReport = false;
  scenario.partial = false;
  scenario.hasUsageSource = true;
  scenario.error = "";
  scenario.environments = [];
  scenario.deviceState = null;
  scenario.nativeUsage = null;
  scenario.providers.clear();
  scenario.list.mockReset();
  scenario.refresh.mockClear();
  scenario.refreshReport.mockClear();
}

it("U7: waits for every machine, then reports totals beside a machine that failed", async () => {
  setup();
  scenario.loadingReport = true;
  scenario.partial = true;
  await using screen = await render(<PulsePage />);
  await expect.element(screen.getByText("Pulse feed · Loading…")).toBeVisible();
  await expect.element(screen.getByText("Offline", { exact: true })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: /^Usage/ }).click();
  await expect.element(screen.getByText("Loading usage…")).toBeVisible();
  await expect.element(screen.getByText("Spend", { exact: true })).not.toBeInTheDocument();
  scenario.partial = false;
  scenario.error = "Usage request failed";
  await screen.getByRole("button", { name: /^Devices/ }).click();
  await screen.getByRole("button", { name: /^Usage/ }).click();
  await expect.element(screen.getByText("Second · Usage request failed")).toBeVisible();
  await expect.element(screen.getByText("Spend", { exact: true })).toBeVisible();
  scenario.error = "";
  await screen.getByRole("button", { name: /^Devices/ }).click();
  await screen.getByRole("button", { name: /^Usage/ }).click();
  await expect.element(screen.getByText("Spend", { exact: true })).toBeVisible();
  expect(screen.getByText("Unpriced", { exact: true }).elements()).toHaveLength(2);
  await expect.element(screen.getByText("$0.00", { exact: true })).not.toBeInTheDocument();
});

it("U2: refreshes the 24-hour window to the time the user presses Refresh", async () => {
  setup();
  using _time = fakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date("2026-12-10T22:00:00Z"));
  await using screen = await render(<PulsePage />);
  await screen.getByRole("button", { name: /^Usage/ }).click();
  await screen.getByRole("combobox", { name: "Date range" }).selectOptions("1");
  vi.setSystemTime(new Date("2026-12-11T04:00:00Z"));
  await screen.getByRole("button", { name: "Refresh Pulse" }).click();
  expect(scenario.refresh).toHaveBeenCalledWith(
    expect.objectContaining({
      resolution: "hour",
      sinceTime: "2026-12-10T04:00:00.000Z",
      untilTime: "2026-12-11T04:00:00.000Z",
    }),
  );
});

it("U1: shows seven counts and flags crashed services on All", async () => {
  setup();
  scenario.report = {
    version: 1,
    services: [{ name: "Fixture service", healthy: false }],
    wallets: [],
  };
  scenario.loadingReport = false;
  await using screen = await render(<PulsePage />);
  const buttons = screen.getByRole("navigation", { name: "Pulse sections" }).getByRole("button");
  expect(buttons.elements()).toHaveLength(7);
  await expect.element(screen.getByRole("button", { name: /All.*alert/i })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /Wallets.*0/ })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Analytics.*not connected/i }))
    .toBeVisible();
  await screen.getByRole("button", { name: /^All/ }).click();
  await expect.element(screen.getByText("Crashed")).toBeVisible();
});

it("U2: shows the last successful update and refresh on every tab", async () => {
  setup();
  scenario.report = { version: 1, services: [] };
  scenario.loadingReport = false;
  using _time = fakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date("2026-12-10T22:00:00Z"));
  await using screen = await render(<PulsePage />);
  vi.setSystemTime(new Date("2026-12-11T04:00:00Z"));
  for (const name of [
    /^All/,
    /^Machines/,
    /^Devices/,
    /^Usage/,
    /^Wallets/,
    /^Analytics/,
    /^Shipping/,
  ]) {
    await screen.getByRole("button", { name }).click();
    await expect
      .element(screen.getByRole("time"))
      .toHaveAttribute("datetime", "2026-12-10T22:00:00.000Z");
    await screen.getByRole("button", { name: "Refresh Pulse" }).click();
  }
  expect(scenario.refreshReport).toHaveBeenCalledTimes(7);
});

it("U22: shows unlinked open pull requests from the host list", async () => {
  setup();
  const refresh = vi.fn();
  const environmentId = EnvironmentId.make("fixture-environment");
  scenario.environments = [
    {
      environmentId,
      label: "Fixture machine",
      connection: { phase: "connected" },
      serverConfig: {} as NonNullable<FixtureEnvironment["serverConfig"]>,
    },
  ];
  const pull = {
    environmentId,
    projectId: "fixture-project",
    repository: "example/demo",
    host: "example.test",
    number: 23,
    title: "Unlinked change",
    state: "open",
    url: "https://example.test/example/demo/pull/23",
  };
  scenario.list.mockImplementation((targets: ReadonlyArray<{ input: { limit: number } }>) => {
    const expanded = targets.some(({ input }) => input.limit > 30);
    const answer = {
      entries: expanded
        ? [
            pull,
            {
              ...pull,
              number: 22,
              title: "Older change",
              url: "https://example.test/example/demo/pull/22",
            },
          ]
        : [pull],
      errors: [],
      providers: [],
      nextCursors: {},
      truncated: !expanded,
    };
    return {
      data: answer,
      error: null,
      failed: [],
      isPending: false,
      observations: [[environmentId, answer, 1]],
      refresh,
    };
  });
  await using screen = await render(<PulsePage />);
  await screen.getByRole("button", { name: /^Shipping/ }).click();
  const link = screen.getByRole("link", { name: /Unlinked change/ });
  await expect.element(link).toBeVisible();
  expect(new URL((link.element() as HTMLAnchorElement).href).searchParams.get("number")).toBe("23");
  const more = screen.getByRole("button", { name: "Load more" });
  await expect.element(more).toBeVisible();
  await more.click();
  await expect.element(screen.getByRole("link", { name: /Older change/ })).toBeVisible();
  await expect.element(link).toBeVisible();
  await screen.getByRole("button", { name: "Refresh Pulse" }).click();
  expect(refresh).toHaveBeenCalled();
  scenario.list.mockReset();
});

it("U5: links to the simulator holder on its owning machine", async () => {
  setup();
  const environmentId = EnvironmentId.make("fixture-machine");
  scenario.environments = [
    {
      environmentId,
      label: "Fixture machine",
      connection: { phase: "connected" },
      serverConfig: null,
    },
  ];
  scenario.deviceState = {
    hostStatus: "ready",
    hosts: [
      {
        id: "local",
        kind: "local",
        label: "Local",
        platforms: [{ platform: "ios", available: true }],
        hubInstalled: true,
        agentDeviceInstalled: true,
      },
    ],
    devices: [
      {
        id: "sim",
        hostId: "local",
        name: "Fixture simulator",
        booted: true,
        version: "19",
        physical: false,
        platform: "ios",
      },
    ],
    sessions: [
      {
        hostId: "local",
        deviceId: "sim",
        threadId: ThreadId.make("fixture-holder"),
        platform: "ios",
        openedAt: "2026-12-10T22:00:00.000Z",
      },
    ],
    hostStatuses: {},
    onboardingCompleted: true,
    agentAccessEnabled: true,
    hubBasePath: "/api/device-hub",
    revision: 1,
  };
  await using screen = await render(<PulsePage />);
  await expect.element(screen.getByText("Fixture simulator", { exact: false })).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Open thread" }))
    .toHaveAttribute("href", "/fixture-machine/fixture-holder");
});

it("U19: flags a crashed service while keeping healthy services visible", async () => {
  setup();
  scenario.report = {
    version: 1,
    services: [
      { name: "Fixture crashed service", healthy: false },
      { name: "Fixture healthy service", healthy: true },
    ],
  };
  await using screen = await render(<PulsePage />);
  await screen.getByRole("button", { name: /^All/ }).click();
  await expect.element(screen.getByText("Crashed", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Running", { exact: true })).toBeVisible();
});

it("U21: displays connected and offline machines", async () => {
  setup();
  scenario.environments = [
    {
      environmentId: EnvironmentId.make("fixture-online"),
      label: "Online machine",
      connection: { phase: "connected" },
      serverConfig: null,
    },
    {
      environmentId: EnvironmentId.make("fixture-offline"),
      label: "Offline machine",
      connection: { phase: "offline" },
      serverConfig: null,
    },
  ];
  await using screen = await render(<PulsePage />);
  await screen.getByRole("button", { name: /Machines, 2, 1 alert/ }).click();
  await expect.element(screen.getByText("Online machine")).toBeVisible();
  await expect.element(screen.getByText("Offline machine")).toBeVisible();
});

it("U1: leaves an explicitly disconnected section without a zero count", async () => {
  setup();
  scenario.report = { version: 1, sites: [], notConnected: ["sites"] };
  await using screen = await render(<PulsePage />);
  await screen.getByRole("button", { name: "Analytics, not connected" }).click();
  await expect.element(screen.getByText("Not connected", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Visitors (7d)")).not.toBeInTheDocument();
});

it("U7: does not display zero spend when usage has no source", async () => {
  setup();
  scenario.hasUsageSource = false;
  await using screen = await render(<PulsePage />);
  await screen.getByRole("button", { name: /^Usage/ }).click();
  await expect.element(screen.getByText("Spend", { exact: true })).not.toBeInTheDocument();
  await expect.element(screen.getByText("$0.00", { exact: true })).not.toBeInTheDocument();
});

it("U9: separates native usage for two instances of the same provider", async () => {
  setup();
  const environmentId = EnvironmentId.make("a");
  const profiles = [
    { id: "work", name: "Work Codex", home: "/fixture/work", model: "Work model" },
    { id: "personal", name: "Personal Codex", home: "/fixture/personal", model: "Personal model" },
  ];
  scenario.providers.set(
    environmentId,
    profiles.map(({ id, name, home }) => ({
      instanceId: ProviderInstanceId.make(id),
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      displayName: name,
      runtimePaths: { homePath: home, shadowHomePath: null },
    })),
  );
  scenario.nativeUsage = {
    contractVersion: 6,
    readAt: "2026-12-10T22:00:00.000Z",
    timeZone: "UTC",
    sinceDay: UsageDay.make("2026-12-10"),
    untilDay: UsageDay.make("2026-12-11"),
    sources: profiles.map(({ home }) => ({
      fingerprint: {
        hostId: "fixture",
        resolvedHomePath: home + "/sessions",
        provider: "codex",
        volumeId: "fixture",
      },
      status: "ok",
      scannedFiles: 1,
      skippedFiles: 0,
      malformedRecords: 0,
      distinctSessions: 1,
      message: null,
    })),
    buckets: profiles.map(({ home, model }) => ({
      day: UsageDay.make("2026-12-10"),
      provider: "codex",
      model,
      sourcePath: home + "/sessions",
      totals: {
        uncachedInputTokens: 2000,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 400,
        reasoningTokens: 0,
      },
      costUsd: 2,
      cacheSavingsUsd: 0,
      costSource: "providerReported",
      records: 1,
      unpricedRecords: 0,
      sessions: 1,
    })),
    pricing: { status: "fresh", source: "Fixture", fetchedAt: null, knownModels: 2 },
    scanDurationMs: 0,
  };
  await using screen = await render(<PulsePage />);
  await screen.getByRole("button", { name: /^Usage/ }).click();
  const work = screen.getByRole("button", { name: /Work Codex/ });
  await expect.element(work).toBeVisible();
  await work.click();
  await expect.element(screen.getByText("Work model")).toBeVisible();
  await expect.element(screen.getByText("Personal model")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: /Personal Codex/ }).click();
  await expect.element(screen.getByText("Personal model")).toBeVisible();
  expect(screen.container.textContent).not.toContain("/fixture/");
});
