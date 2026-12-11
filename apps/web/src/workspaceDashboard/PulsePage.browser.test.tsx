import { expect, it, vi } from "vite-plus/test";
import { fakeTimers, render } from "../../test/render";
import { PulsePage } from "./PulsePage";

const scenario = vi.hoisted(() => ({
  refresh: vi.fn(),
  partial: false,
  error: "",
  loadingReport: false,
}));

vi.mock("../state/environments", () => ({ useEnvironments: () => ({ environments: [] }) }));
vi.mock("./pulseFeed", () => ({
  usePulseReport: () => ({
    report: null,
    loading: scenario.loadingReport,
    refreshReport: vi.fn(),
  }),
}));
vi.mock("../state/usage", () => ({
  useUsage: () => ({
    selectedEnvironments: [
      { environmentId: "a", label: "First", summary: {}, error: null },
      {
        environmentId: "b",
        label: "Second",
        summary: scenario.partial || scenario.error ? null : {},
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

it("waits for every machine, then reports totals beside a machine that failed", async () => {
  scenario.loadingReport = true;
  scenario.partial = true;
  await using screen = await render(<PulsePage />);
  await expect.element(screen.getByText("Loading…").first()).toBeVisible();
  await expect.element(screen.getByText("Offline", { exact: true })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Usage", exact: true }).click();
  await expect.element(screen.getByText("Loading usage…")).toBeVisible();
  await expect.element(screen.getByText("Spend", { exact: true })).not.toBeInTheDocument();
  scenario.partial = false;
  scenario.error = "Usage request failed";
  await screen.getByRole("button", { name: "Devices", exact: true }).click();
  await screen.getByRole("button", { name: "Usage", exact: true }).click();
  await expect.element(screen.getByText("Second · Usage request failed")).toBeVisible();
  await expect.element(screen.getByText("Spend", { exact: true })).toBeVisible();
  scenario.error = "";
  await screen.getByRole("button", { name: "Devices", exact: true }).click();
  await screen.getByRole("button", { name: "Usage", exact: true }).click();
  await expect.element(screen.getByText("Spend", { exact: true })).toBeVisible();
  expect(screen.getByText("Unpriced", { exact: true }).elements()).toHaveLength(2);
  await expect.element(screen.getByText("$0.00", { exact: true })).not.toBeInTheDocument();
});

it("refreshes the 24-hour window to the time the user presses Refresh", async () => {
  using _time = fakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date("2026-12-10T22:00:00Z"));
  await using screen = await render(<PulsePage />);
  await screen.getByRole("button", { name: "Usage", exact: true }).click();
  await screen.getByRole("combobox", { name: "Date range" }).selectOptions("1");
  vi.setSystemTime(new Date("2026-12-11T04:00:00Z"));
  await screen.getByRole("button", { name: "Refresh usage" }).click();
  expect(scenario.refresh).toHaveBeenCalledWith(
    expect.objectContaining({
      resolution: "hour",
      sinceTime: "2026-12-10T04:00:00.000Z",
      untilTime: "2026-12-11T04:00:00.000Z",
    }),
  );
});
