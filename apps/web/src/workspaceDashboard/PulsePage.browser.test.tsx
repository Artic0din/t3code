import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { RotateCwIcon } from "lucide-react";
import { look } from "../../test/look";
import { fakeTimers, render } from "../../test/render";
import { Button } from "../components/ui/button";
import { getThemeSnapshot, setAppearanceMode } from "../hooks/useTheme";
import { PulsePage } from "./PulsePage";
import { environmentCatalog } from "../connection/catalog";
import {
  AVAILABLE_CONNECTION_STATE,
  ConnectionTransientError,
} from "@t3tools/client-runtime/connection";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  UsageDay,
  ThreadId,
  type DeviceServiceState,
  type HostResourcesSnapshot,
  type ServerProvider,
  type ThreadLinkedPullRequest,
  type UsageSummary,
} from "@t3tools/contracts";
import type { EnvironmentPresentation } from "../state/environments";
import { serverEnvironment } from "../state/server";
import type { AssignableProject } from "../components/pullRequest/pullRequestProjectAssignment.logic";
import type { PulseReport } from "./pulseFeed";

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

const fixtureFingerprint = {
  provider: "codex",
  hostId: "fixture",
  resolvedHomePath: "/fixture",
  volumeId: "fixture",
};

const scenario = vi.hoisted(() => ({
  refresh: vi.fn(),
  partial: false,
  hasUsageSource: true,
  error: "",
  loadingReport: false,
  report: null as PulseReport | null,
  environments: [] as ReadonlyArray<FixtureEnvironment>,
  deviceState: null as DeviceServiceState | null,
  nativeUsage: null as UsageSummary | null,
  providers: new Map<EnvironmentId, ReadonlyArray<FixtureProvider>>(),
  refreshReport: vi.fn(),
  invalidate: vi.fn(),
  retryNow: vi.fn(),
  projects: [] as AssignableProject[],
  threads: [] as Array<{
    environmentId: EnvironmentId;
    projectId: ProjectId;
    pullRequests: unknown[];
    branchPullRequest?: ThreadLinkedPullRequest;
  }>,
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
vi.mock("../state/entities", () => ({
  useProjects: () => scenario.projects,
  useThreadShells: () => scenario.threads,
  useThreadShell: () => null,
}));
vi.mock("../state/use-atom-command", async () => {
  const { environmentCatalog } = await import("../connection/catalog");
  return {
    useAtomCommand: (command: unknown) =>
      command === environmentCatalog.retryNow ? scenario.retryNow : scenario.invalidate,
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
  pullRequestEnvironment: { invalidate: {} },
  usePullRequestHostList: (targets: unknown) => {
    const answer = scenario.list(targets) ?? {
      data: null,
      error: null,
      failed: [],
      isPending: false,
      observations: [],
      refresh: vi.fn(),
    };
    return answer;
  },
}));
vi.mock("../state/usage", () => ({
  useUsage: () => ({
    selectedEnvironments: [
      {
        environmentId: "a",
        label: "First",
        summary: scenario.nativeUsage ?? {
          contractVersion: 6,
          readAt: "2026-12-10T22:00:00.000Z",
          buckets: [],
          sources: scenario.hasUsageSource
            ? [{ status: "ok", fingerprint: fixtureFingerprint, distinctSessions: 0 }]
            : [],
        },
        error: null,
      },
      {
        environmentId: "b",
        label: "Second",
        summary:
          scenario.partial || scenario.error
            ? null
            : { contractVersion: 6, buckets: [], sources: [] },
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
  scenario.projects = [];
  scenario.threads = [];
  scenario.invalidate.mockReset();
  scenario.retryNow.mockReset();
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
  await expect.element(screen.getByText(/Pulse feed · Loading/)).toBeVisible();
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

it("U2: renews the machines' time only when one of them answers Refresh", async () => {
  setup();
  using _time = fakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date("2026-12-10T22:00:00Z"));
  const offline = EnvironmentId.make("fixture-offline");
  scenario.environments = [
    {
      environmentId: EnvironmentId.make("fixture-online"),
      label: "Online machine",
      connection: { phase: "connected" },
      serverConfig: null,
    },
    {
      environmentId: offline,
      label: "Offline machine",
      connection: { phase: "offline" },
      serverConfig: null,
    },
  ];
  const answer = vi.fn<() => Effect.Effect<HostResourcesSnapshot, ConnectionTransientError>>();
  const resources = Atom.make(Effect.suspend(answer));
  using _resources = vi.spyOn(serverEnvironment, "hostResources").mockReturnValue(resources);
  await using screen = await render(<PulsePage />);
  await screen.getByRole("button", { name: "Machines", exact: true }).click();
  const time = screen.locator.getByText(/Last observed/).getByRole("time");
  await expect.element(time).toHaveAttribute("datetime", "2026-12-10T22:00:00.000Z");

  vi.setSystemTime(new Date("2026-12-10T22:05:00Z"));
  answer.mockReturnValue(
    Effect.fail(new ConnectionTransientError({ reason: "network", detail: "No answer" })),
  );
  const refresh = screen.getByRole("button", { name: "Refresh Pulse" });
  await refresh.click();
  await expect.poll(() => answer.mock.calls.length).toBeGreaterThan(0);
  expect(scenario.retryNow.mock.calls).toEqual([[offline]]);
  await vi.advanceTimersByTimeAsync(500);
  await expect.element(time).toHaveAttribute("datetime", "2026-12-10T22:00:00.000Z");

  answer.mockReturnValue(Effect.succeed({} as HostResourcesSnapshot));
  await refresh.click();
  await expect
    .element(time)
    .toHaveAttribute("datetime", expect.stringMatching(/^2026-12-10T22:05:/));

  await screen.getByRole("button", { name: "All", exact: true }).click();
  answer.mockClear();
  await refresh.click();
  await expect.poll(() => answer.mock.calls.length).toBeGreaterThan(0);
});

it("U2: draws Refresh as T3's own extra-small outline button", async () => {
  setup();
  await using screen = await render(
    <>
      <PulsePage />
      <Button variant="outline" size="xs" data-testid="plain">
        <RotateCwIcon aria-hidden />
        Refresh
      </Button>
    </>,
  );
  const refresh = screen.getByRole("button", { name: "Refresh Pulse" });
  await expect.element(refresh).toBeVisible();
  expect(look(refresh.element())).toEqual(look(screen.getByTestId("plain").element()));
});

it("U1: shows seven counts and flags crashed services on All", async () => {
  setup();
  scenario.report = {
    version: 1,
    services: [{ name: "Fixture service", healthy: false }],
    wallets: [{ name: "Credit A", description: "Prepaid", low: false }],
    subscriptions: [
      { name: "Plan A", description: "Monthly" },
      { name: "Plan B", description: "Monthly" },
    ],
    phone: { name: "Phone", system: "Android", locked: false, batteryPercent: 50 },
    ledger: [
      { id: "1", title: "Test A", device: "Phone A", state: "active" },
      { id: "2", title: "Test B", device: "Phone B", state: "queued" },
    ],
  };
  scenario.loadingReport = false;
  await using screen = await render(<PulsePage />);
  const buttons = screen.getByRole("navigation", { name: "Pulse sections" }).getByRole("button");
  expect(buttons.elements()).toHaveLength(7);
  await expect
    .element(screen.getByRole("button", { name: "All", exact: true }))
    .toHaveAttribute("aria-description", "6, 2 alerts");
  await expect
    .element(screen.getByRole("button", { name: "Wallets", exact: true }))
    .toHaveAttribute("aria-description", "2");
  await expect
    .element(screen.getByRole("button", { name: "Analytics", exact: true }))
    .toHaveAttribute("aria-description", "not connected");
  await expect
    .element(screen.getByRole("button", { name: "Devices" }).getByText("2"))
    .toBeVisible();
  await screen.getByRole("button", { name: "All" }).click();
  await expect.element(screen.getByText("Crashed")).toBeVisible();
});

it("U2: shows source-specific times and labels undated feeds as read", async () => {
  setup();
  scenario.report = { version: 1, services: [] };
  using _time = fakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date("2026-12-10T22:00:00Z"));
  await using screen = await render(<PulsePage />);
  await expect.element(screen.getByText(/Last read/)).toBeVisible();
  vi.setSystemTime(new Date("2026-12-11T04:00:00Z"));
  await screen.getByRole("button", { name: "Shipping" }).click();
  await expect.element(screen.getByText(/No successful update/)).toBeVisible();
  await expect.element(screen.getByText(/just now/)).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Refresh Pulse" })).toBeVisible();
});

it("distinguishes a loading feed, an offline feed, and omitted sections", async () => {
  setup();
  using env = new DisposableStack();
  vi.stubEnv("VITE_WORKSPACE_PULSE_PATH", "/test-pulse");
  env.defer(() => {
    vi.unstubAllEnvs();
  });
  scenario.loadingReport = true;
  await using screen = await render(<PulsePage />);
  const ledger = (await screen.getByText("Device ledger").findElement()).parentElement!;
  expect(ledger.textContent).toContain("Loading");
  scenario.loadingReport = false;
  await screen.rerender(<PulsePage />);
  expect(screen.getByText("Phone status").element().parentElement?.textContent).toContain(
    "Offline",
  );
  expect(screen.getByText("Device ledger").element().parentElement?.textContent).toContain(
    "Offline",
  );
  scenario.report = { version: 1, notConnected: ["phone"] };
  await screen.rerender(<PulsePage />);
  expect(screen.getByText("Phone status").element().parentElement?.textContent).toContain(
    "Not connected",
  );
});

it("U22: shows live open pull requests and drops stale chat links after a complete refresh", async () => {
  setup();
  let truncated = true;
  const refresh = vi.fn(() => {
    truncated = false;
  });
  const environmentId = EnvironmentId.make("fixture-environment");
  scenario.environments = [
    {
      environmentId,
      label: "Fixture machine",
      connection: { phase: "connected" },
      serverConfig: {} as NonNullable<FixtureEnvironment["serverConfig"]>,
    },
  ];
  const projectId = ProjectId.make("fixture-project");
  const offlineId = EnvironmentId.make("fixture-offline");
  const otherProjectId = ProjectId.make("other-project");
  scenario.environments = [
    ...scenario.environments,
    {
      environmentId: offlineId,
      label: "Offline machine",
      connection: { phase: "offline" },
      serverConfig: null,
    },
  ];
  scenario.projects = [
    {
      id: projectId,
      environmentId,
      repositoryIdentity: { canonicalKey: "example.test/example/demo" },
    },
    {
      id: projectId,
      environmentId: offlineId,
      repositoryIdentity: { canonicalKey: "example.test/example/demo" },
    },
    {
      id: otherProjectId,
      environmentId,
      repositoryIdentity: { canonicalKey: "gitlab.test/example/demo" },
    },
  ];
  const pull = {
    environmentId,
    projectId,
    repository: "example/demo",
    host: "example.test",
    number: 23,
    title: "Unlinked change",
    state: "open",
    url: "https://example.test/example/demo/pull/23",
  };
  scenario.threads = [
    {
      environmentId: offlineId,
      projectId,
      branchPullRequest: {
        projectId,
        repository: pull.repository,
        number: 25,
        url: "https://example.test/example/demo/pull/25",
      },
      pullRequests: [
        { ...pull, source: "agent", snapshot: { title: "Duplicate linked change", state: "open" } },
        {
          ...pull,
          number: 24,
          url: "https://example.test/example/demo/pull/24",
          source: "agent",
          snapshot: { title: "Beta landing page", state: "open" },
        },
      ],
    },
    {
      environmentId,
      projectId: otherProjectId,
      pullRequests: [
        {
          ...pull,
          host: "gitlab.test",
          url: "https://gitlab.test/example/demo/-/merge_requests/23",
          source: "agent",
          snapshot: { title: "Unread forge change", state: "open" },
        },
      ],
    },
  ];
  const readAt = "2026-12-10T22:00:00.000Z";
  scenario.list.mockImplementation(([target]) => {
    if (!target) return undefined;
    const answer = {
      entries: [pull],
      errors: [],
      providers: [{ host: "example.test", configured: true }],
      nextCursors: {},
      truncated,
    };
    return {
      data: answer,
      error: null,
      isPending: false,
      observations: [[environmentId, answer, Date.parse(readAt)]],
      failed: [],
      refresh,
    };
  });
  await using screen = await render(<PulsePage />);
  await screen.getByRole("button", { name: /^Shipping/ }).click();
  expect(scenario.list.mock.calls[0]?.[0]).toEqual([]);
  await expect.element(screen.getByRole("link", { name: /Beta landing page/ })).toBeVisible();
  expect.soft(screen.getByRole("link", { name: /example\/demo #25/ }).query()).toBeNull();
  await expect.element(screen.getByText("Duplicate linked change")).not.toBeInTheDocument();
  const link = screen.getByRole("link", { name: /Unlinked change/ });
  await expect.element(link).toBeVisible();
  expect(new URL((link.element() as HTMLAnchorElement).href).searchParams.get("number")).toBe("23");
  const requests = [{ environmentId, input: { state: "open", involvement: "all", limit: 500 } }];
  expect(scenario.list).toHaveBeenCalledWith(requests);
  await expect.element(screen.getByRole("time")).toHaveAttribute("datetime", readAt);
  await screen.getByRole("button", { name: "Refresh Pulse" }).click();
  expect(scenario.invalidate).toHaveBeenCalledWith({ environmentId, input: {} });
  expect(refresh).toHaveBeenCalledWith(requests);
  await screen.rerender(<PulsePage />);
  expect(screen.getByText("Beta landing page").query()).toBeNull();
  expect(screen.getByText("Unread forge change").query()).not.toBeNull();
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

it("U5: counts T3's simulators when the ledger is empty because no agent has reported", async () => {
  setup();
  scenario.environments = [
    {
      environmentId: EnvironmentId.make("fixture-machine"),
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
    sessions: [],
    hostStatuses: {},
    onboardingCompleted: true,
    agentAccessEnabled: true,
    hubBasePath: "/api/device-hub",
    revision: 1,
  };
  scenario.report = { version: 1 };
  await using screen = await render(<PulsePage />);
  const all = screen.getByRole("button", { name: "All", exact: true });
  const devices = screen.getByRole("button", { name: "Devices", exact: true });
  await expect.element(devices).toHaveAttribute("aria-description", "1");
  const total = all.element().getAttribute("aria-description");
  // The server now sends an empty ledger rather than none.
  scenario.report = { version: 1, ledger: [] };
  await screen.rerender(<PulsePage />);
  await expect.element(screen.getByText("No test slots")).toBeVisible();
  await expect.element(devices).toHaveAttribute("aria-description", "1");
  await expect.element(devices.getByText("1", { exact: true })).toBeVisible();
  await expect.element(all).toHaveAttribute("aria-description", total);
});

it.each(["light", "dark"] as const)(
  "U1: draws every focus ring at 3:1 against what sits behind it in %s",
  async (mode) => {
    setup();
    const { appearanceMode } = getThemeSnapshot();
    using _mode = { [Symbol.dispose]: () => void setAppearanceMode(appearanceMode) };
    setAppearanceMode(mode);
    scenario.report = {
      version: 1,
      services: [{ name: "Fixture service", healthy: true }],
      wallets: [
        {
          name: "Credit A",
          description: "Prepaid",
          low: true,
          billingUrl: "https://example.com/a",
        },
        {
          name: "Credit B",
          description: "Prepaid",
          low: false,
          billingUrl: "https://example.com/b",
        },
      ],
      subscriptions: [
        { name: "Plan A", description: "Monthly", billingUrl: "https://example.com/plan" },
      ],
      ledger: [
        {
          id: "1",
          title: "Test A",
          device: "Phone A",
          state: "active",
          owner: {
            environmentId: EnvironmentId.make("fixture-machine"),
            threadId: ThreadId.make("fixture-holder"),
          },
        },
        { id: "2", title: "Test B", device: "Phone B", state: "recent" },
      ],
      sites: [
        { domain: "a.example", visitors: 3, pageviews: 4, today: 1, days: [0, 1, 0, 2, 0, 0, 1] },
        { domain: "b.example", visitors: 0, pageviews: 0, today: 0, days: [0, 0, 0, 0, 0, 0, 0] },
      ],
      gateway: [
        { fingerprint: "12ab34cd", machine: "A", route: "alpha", requests: 4, cap: 9, errors: 0 },
      ],
    };
    await using screen = await render(<PulsePage />);
    await screen.getByRole("button", { name: "All", exact: true }).click();
    await screen.getByRole("button", { name: /^Subscriptions & billing pages/ }).click();
    await expect.element(screen.getByRole("link", { name: "Top up" })).toBeVisible();
    const canvas = document.querySelector("[data-workspace-pulse]")!;
    const rings = new Map<string, number>();
    (document.activeElement as HTMLElement | null)?.blur();
    const seen = new Set<Element>();
    for (let step = 0; step < 80; step += 1) {
      await userEvent.tab();
      const focused = document.activeElement;
      if (!(focused instanceof HTMLElement) || !canvas.contains(focused)) continue;
      if (seen.has(focused)) break;
      seen.add(focused);
      const style = getComputedStyle(focused);
      if (style.outlineStyle === "none") continue;
      // A ring drawn inside the control sits over the control; one outside it, over what holds it.
      const behind = Number.parseFloat(style.outlineOffset) < 0 ? focused : focused.parentElement!;
      rings.set(
        `${focused.tagName} ${focused.textContent?.trim() || focused.getAttribute("aria-label")}`,
        contrastOver(behind, style.outlineColor),
      );
    }
    expect([...rings.keys()]).toContain("A Top up");
    for (const [control, ratio] of rings) expect(ratio, control).toBeGreaterThanOrEqual(3);
  },
);

/** WCAG contrast of `color` over the first background painted at or above `element`. */
function contrastOver(element: Element, color: string) {
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  const layers: string[] = [];
  for (let at: Element | null = element; at; at = at.parentElement) {
    layers.unshift(getComputedStyle(at).backgroundColor);
  }
  const luminance = (paint: readonly string[]) => {
    context.clearRect(0, 0, 1, 1);
    for (const layer of ["#fff", ...paint]) {
      context.fillStyle = layer;
      context.fillRect(0, 0, 1, 1);
    }
    const [red = 0, green = 0, blue = 0] = Array.from(
      context.getImageData(0, 0, 1, 1).data,
      (channel) =>
        channel <= 10 ? channel / 255 / 12.92 : ((channel / 255 + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue + 0.05;
  };
  const pair = [luminance(layers), luminance([...layers, color])];
  return Math.max(...pair) / Math.min(...pair);
}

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
  scenario.environments = [
    ...scenario.environments,
    {
      environmentId: EnvironmentId.make("fixture-connecting"),
      label: "Connecting machine",
      connection: { phase: "connecting" },
      serverConfig: null,
    },
  ];
  await screen.rerender(<PulsePage />);
  const retrying = EnvironmentId.make("fixture-retrying");
  const unreachable = EnvironmentId.make("fixture-unreachable");
  const tunnel = EnvironmentId.make("fixture-tunnel-down");
  scenario.environments = [
    ...scenario.environments,
    ...[retrying, unreachable, tunnel].map((environmentId) => ({
      environmentId,
      label: environmentId,
      connection: { phase: "reconnecting" as const },
      serverConfig: null,
    })),
  ];
  const unreachableState = Atom.make(
    AsyncResult.success({
      ...AVAILABLE_CONNECTION_STATE,
      phase: "backoff" as const,
      lastFailure: new ConnectionTransientError({
        reason: "network",
        detail: "Could not reach the test machine",
      }),
    }),
  );
  const tunnelState = Atom.make(
    AsyncResult.success({
      ...AVAILABLE_CONNECTION_STATE,
      phase: "backoff" as const,
      lastFailure: new ConnectionTransientError({
        reason: "endpoint-unavailable",
        failureCause: "tunnel_down",
        detail: "The test machine's tunnel is down",
      }),
    }),
  );
  const stateAtom = environmentCatalog.stateAtom;
  using _state = vi.spyOn(environmentCatalog, "stateAtom").mockImplementation((id) => {
    if (id === unreachable) return unreachableState;
    if (id === tunnel) return tunnelState;
    return stateAtom(id);
  });
  await screen.rerender(<PulsePage />);
  const tab = screen.getByRole("button", { name: "Machines", exact: true });
  expect(tab.element().getAttribute("aria-description")).toBe("6, 3 alerts");
  await tab.click();
  expect(screen.getByText("Connecting", { exact: true }).elements()).toHaveLength(2);
  expect(screen.getByText("Offline", { exact: true }).elements()).toHaveLength(3);
  await expect.element(screen.getByText("Online machine")).toBeVisible();
  await expect.element(screen.getByText("Offline machine")).toBeVisible();
});

it("U1: leaves an explicitly disconnected section without a zero count", async () => {
  setup();
  scenario.report = { version: 1, sites: [], notConnected: ["sites"] };
  await using screen = await render(<PulsePage />);
  await screen.getByRole("button", { name: "Analytics", exact: true }).click();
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

it("keeps both native account groups visible alongside gateway models", async () => {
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
  scenario.report = {
    version: 1,
    gateway: [
      {
        fingerprint: "1a2b3c4d",
        machine: "Fixture",
        route: "fixture-route",
        requests: 1,
        cap: 4,
        errors: 0,
        models: [{ model: "Gateway model", requests: 1 }],
      },
    ],
  };
  await using screen = await render(<PulsePage />);
  await screen.getByRole("button", { name: /^Usage/ }).click();
  await expect.element(screen.getByText("Work Codex")).toBeVisible();
  await expect.element(screen.getByText("Work model")).toBeVisible();
  await expect.element(screen.getByText("Personal model")).toBeVisible();
  expect(screen.container.textContent).not.toContain("/fixture/");
});

it("reports a usage source failure and incompatible versions without displaying zero spend", async () => {
  setup();
  scenario.nativeUsage = {
    contractVersion: 6,
    readAt: "2026-12-10T22:00:00.000Z",
    buckets: [],
    sinceDay: UsageDay.make("2026-12-10"),
    untilDay: UsageDay.make("2026-12-10"),
    timeZone: "UTC",
    pricing: { status: "fresh", source: "Fixture", fetchedAt: null, knownModels: 0 },
    scanDurationMs: 0,
    sources: [
      {
        status: "failed",
        message: "Usage directory could not be read",
        fingerprint: { ...fixtureFingerprint, provider: "codex" },
        scannedFiles: 0,
        skippedFiles: 0,
        malformedRecords: 0,
        distinctSessions: 0,
      },
    ],
  };
  await using screen = await render(<PulsePage />);
  await screen.getByRole("button", { name: "Usage" }).click();
  await expect.element(screen.getByText(/Usage directory could not be read/)).toBeVisible();
  scenario.nativeUsage = {
    ...scenario.nativeUsage,
    contractVersion: 0,
    sources: [{ ...scenario.nativeUsage.sources[0]!, status: "ok" }],
  };
  await screen.rerender(<PulsePage />);
  await expect.element(screen.getByText(/Usage unavailable/)).toBeVisible();
  await expect.element(screen.getByText("Spend", { exact: true })).not.toBeInTheDocument();
});

it("warns about unread repositories after connection fails and clears the warning after a successful read", async () => {
  setup();
  const machine = (label: string, phase: FixtureEnvironment["connection"]["phase"]) => ({
    environmentId: EnvironmentId.make(label),
    label,
    connection: { phase },
    serverConfig: {} as NonNullable<FixtureEnvironment["serverConfig"]>,
  });
  const first = machine("First machine", "connected");
  const second = machine("Second machine", "connecting");
  const projectId = ProjectId.make("shared-project");
  scenario.projects = [first, second].map(({ environmentId }) => ({
    id: projectId,
    environmentId,
    repositoryIdentity: { canonicalKey: "github.com/example/demo" },
  }));
  scenario.environments = [first, second];
  scenario.list.mockImplementation(([target]) => {
    if (!target) return undefined;
    const configured = target.environmentId === second.environmentId;
    const answer = {
      entries: [],
      errors: [],
      truncated: false,
      nextCursors: {},
      providers: [
        {
          host: "github.com",
          configured,
          projectIds: [projectId],
          detail: configured ? null : "GitHub CLI is not signed in",
        },
      ],
    };
    return {
      data: answer,
      error: null,
      failed: [],
      isPending: false,
      observations: [[target.environmentId, answer, 1]],
      refresh: vi.fn(),
    };
  });
  await using screen = await render(<PulsePage />);
  const tab = screen.getByRole("button", { name: "Shipping", exact: true });
  await tab.click();
  await expect.element(screen.getByText("GitHub CLI is not signed in")).toBeVisible();
  await expect.element(tab).toHaveAttribute("aria-description", "unavailable, 1 alert");
  const warning = screen.getByText("Some pull request repositories are on offline machines");
  expect(warning.query()).toBeNull();
  scenario.environments = [first, { ...second, connection: { phase: "error" } }];
  await screen.rerender(<PulsePage />);
  expect(warning.query()).not.toBeNull();
  scenario.environments = [first, { ...second, connection: { phase: "connected" } }];
  await screen.rerender(<PulsePage />);
  await expect.element(screen.getByText("No open pull requests")).toBeVisible();
  await expect.element(tab).toHaveAttribute("aria-description", "0");
});

it("links to Pull Requests when Shipping reaches the server limit", async () => {
  setup();
  const environmentId = EnvironmentId.make("fixture-large-repo");
  const projectId = ProjectId.make("large-project");
  scenario.environments = [
    {
      environmentId,
      label: "Fixture",
      connection: { phase: "connected" },
      serverConfig: {} as NonNullable<FixtureEnvironment["serverConfig"]>,
    },
  ];
  scenario.projects = [{ id: projectId, environmentId }];
  scenario.list.mockImplementation(([target]) => {
    if (!target) return undefined;
    const answer = {
      entries: [],
      errors: [],
      truncated: true,
      nextCursors: {},
      providers: [{ host: "github.com", configured: true, projectIds: [projectId] }],
    };
    return {
      data: answer,
      error: null,
      failed: [],
      isPending: false,
      observations: [[environmentId, answer, 1]],
      refresh: vi.fn(),
    };
  });
  await using screen = await render(<PulsePage />);
  await screen.getByRole("button", { name: "Shipping", exact: true }).click();
  const link = screen.getByRole("link", { name: "Open Pull Requests" });
  await expect.element(link).toBeVisible();
  expect(link.element().parentElement?.textContent).toContain("This list is incomplete.");
  const url = new URL((link.element() as HTMLAnchorElement).href);
  expect(url.pathname).toBe("/pull-requests");
  expect(url.searchParams.get("state")).toBe("open");
});
