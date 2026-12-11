import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../test/render";
import styles from "./pulse.module.css";
import {
  AnalyticsReport,
  GatewayReport,
  LedgerReport,
  PhoneReport,
  WalletReport,
} from "./PulseReports";
import { readPulseReport } from "./pulseFeed";
import * as clock from "../hooks/useNowMinute";

vi.mock("../hooks/useNowMinute", { spy: true });

it("U13: renders each site's seven-day sparkline", async () => {
  await using screen = await render(<AnalyticsReport sites={sites} />, { router: false }); // No navigation.
  await expect.element(screen.getByRole("img", { name: "1, 1, 0, 2, 1, 2, 3" })).toBeVisible();
  await expect.element(screen.getByRole("img", { name: "0, 0, 1, 0, 0, 1, 2" })).toBeVisible();
});

it("U20: opens a shared disclosure with the keyboard and exposes its expanded state", async () => {
  await using screen = await render(
    <LedgerReport
      slots={[{ id: "complete", device: "Test device", title: "Finished run", state: "recent" }]}
    />,
    { router: false }, // This fixture has no thread links.
  );
  const recent = screen.getByRole("button", { name: /^Recent/ });
  await expect.element(recent).toHaveAttribute("aria-expanded", "false");
  (recent.element() as HTMLButtonElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(recent).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("Finished run", { exact: false })).toBeVisible();
});

it("U11: filters gateway data without exposing other machine groups", async () => {
  await using screen = await render(
    <GatewayReport
      rows={[
        { fingerprint: "12ab34cd", machine: "A", route: "alpha", requests: 4, cap: 100, errors: 1 },
        { fingerprint: "34bc56de", machine: "B", route: "beta", requests: 1, cap: 20, errors: 0 },
      ]}
    />,
  );
  await screen.getByRole("combobox").selectOptions(JSON.stringify(["machine", "A"]));
  const key = screen.getByRole("button", { name: /12ab34cd/ });
  await expect.element(key).toHaveTextContent("12ab34cd1 error");
  await key.click();
  await expect.element(screen.getByText("1 / 20 requests")).not.toBeInTheDocument();
  await expect.element(screen.getByText("4 / 100 requests")).toBeVisible();
});

it("U12: rejects malformed private feed data and leaves an absent channel offline", () => {
  expect(readPulseReport({ version: 1 })).toEqual({ version: 1 });
  expect(
    readPulseReport({
      version: 1,
      sites: [{ domain: "example", visitors: 1, pageviews: 1, today: 1, days: [1] }],
    }),
  ).toBeNull();
  expect(
    readPulseReport({
      version: 1,
      wallets: [{ name: "x", description: "x", low: true, billingUrl: "javascript:void(0)" }],
    }),
  ).toBeNull();
  expect(
    readPulseReport({
      version: 1,
      gateway: [
        {
          fingerprint: "a-full-private-key",
          machine: "A",
          route: "a",
          requests: 0,
          cap: 1,
          errors: 0,
        },
      ],
    }),
  ).toBeNull();
});

it("U3: shows the phone and its last test run", async () => {
  await using screen = await render(
    <PhoneReport
      phone={{
        name: "Fixture phone",
        system: "Android 16",
        locked: true,
        batteryPercent: 81,
        currentApp: "Fixture app",
        lastRun: "Checkout smoke test",
      }}
    />,
  );
  for (const text of [
    "Fixture phone",
    "Locked",
    "81%",
    "On screen: Fixture app",
    "Checkout smoke test",
  ]) {
    await expect.element(screen.getByText(text)).toBeVisible();
  }
});

it("U6: shows a ledger slot's age and links its title to the owner", async () => {
  const slot = {
    id: "queued",
    device: "Test device",
    title: "Waiting for a test",
    state: "queued",
    owner: {
      environmentId: EnvironmentId.make("fixture-environment"),
      threadId: ThreadId.make("fixture-thread"),
    },
    updatedAt: "2026-12-10T22:00:00.000Z",
  } as const;
  using _now = vi.spyOn(clock, "useNowMinute").mockReturnValue("2026-12-10T22:05");
  await using screen = await render(<LedgerReport slots={[slot]} />);
  await expect.element(screen.getByRole("time")).toHaveTextContent("5 minutes ago");
  await expect
    .element(screen.getByRole("link", { name: "Open Waiting for a test" }))
    .toHaveAttribute("href", "/fixture-environment/fixture-thread");
  await expect.element(screen.getByRole("time")).toHaveAttribute("datetime", slot.updatedAt);
});

it("U9: ranks models within routes and respects the gateway filter", async () => {
  const alpha = {
    fingerprint: "12ab34cd",
    machine: "A",
    route: "alpha",
    requests: 20,
    cap: 100,
    errors: 1,
    models: [
      { model: "Small", requests: 5 },
      { model: "Large", requests: 15 },
    ],
  };
  const beta = {
    fingerprint: "12ab34cd",
    machine: "A",
    route: "beta",
    requests: 2,
    cap: 10,
    errors: 1,
    models: [{ model: "Other", requests: 2 }],
  };
  await using screen = await render(<GatewayReport rows={[alpha, beta]} />);
  const route = screen.getByRole("button", { name: /alpha/ });
  await route.click();
  const names = screen
    .getByRole("list")
    .getByRole("listitem")
    .elements()
    .map((item) => item.textContent);
  expect(names).toEqual(["Large15", "Small5"]);
  await screen
    .getByRole("combobox", { name: "Filter gateway" })
    .selectOptions(JSON.stringify(["route", "beta"]));
  await expect.element(route).not.toBeInTheDocument();
});

it("shows gateway routes even when a feed omits their model counts", async () => {
  await using screen = await render(
    <GatewayReport
      rows={[
        {
          fingerprint: "12ab34cd",
          machine: "Fixture",
          route: "Fast route",
          requests: 2,
          cap: 20,
          errors: 0,
        },
      ]}
    />,
    { router: false }, // No navigation.
  );
  const models = screen.getByRole("region", { name: "Top models by route" });
  await models.getByRole("button", { name: /Fast route/ }).click();
  await expect.element(models.getByText("No models reported")).toBeVisible();
});

const sites = [
  { domain: "demo.test", visitors: 10, pageviews: 20, today: 3, days: [1, 1, 0, 2, 1, 2, 3] },
  { domain: "other.test", visitors: 4, pageviews: 9, today: 2, days: [0, 0, 1, 0, 0, 1, 2] },
  { domain: "quiet.test", visitors: 0, pageviews: 0, today: 0, days: [0, 0, 0, 0, 0, 0, 0] },
];

it("U14: totals all traffic and counts active sites", async () => {
  await using screen = await render(<AnalyticsReport sites={sites} />, { router: false }); // No navigation.
  await expect.element(screen.getByText("14", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("29", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("5", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("2/3", { exact: true })).toBeVisible();
});

it("U15: keeps zero-traffic sites folded until opened", async () => {
  await using screen = await render(<AnalyticsReport sites={sites} />, { router: false }); // No navigation.
  const fold = screen.getByRole("button", { name: /Zero visits in 7 days/ });
  await expect.element(fold).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByText("quiet.test")).not.toBeInTheDocument();
  await fold.click();
  await expect.element(screen.getByText("quiet.test")).toBeVisible();
});

it("U16: renders monograms and inline charts without requesting favicons", async () => {
  await using screen = await render(<AnalyticsReport sites={sites} />, { router: false }); // No navigation.
  await expect.element(screen.getByText("demo.test")).toBeVisible();
  expect(screen.container.querySelectorAll("img, link, image")).toHaveLength(0);
  expect(screen.container.querySelectorAll("svg polygon")).toHaveLength(2);
});

it("U17: flags low credit and links to the billing page", async () => {
  await using screen = await render(
    <WalletReport
      wallets={[
        {
          name: "Fixture credits",
          description: "Test balance",
          low: true,
          billingUrl: "https://example.test/billing",
        },
      ]}
    />,
    { router: false },
  ); // The billing link is external.
  await expect.element(screen.getByText("Low", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Top up" }))
    .toHaveAttribute("href", "https://example.test/billing");
});

it("U18: folds subscriptions behind a counted row", async () => {
  await using screen = await render(
    <WalletReport
      subscriptions={[
        {
          name: "Fixture plan",
          description: "Test subscription",
          billingUrl: "https://example.test/plan",
        },
      ]}
    />,
    { router: false },
  ); // No navigation.
  const fold = screen.getByRole("button", { name: /Subscriptions.*1/ });
  await expect.element(fold).toHaveAttribute("aria-expanded", "false");
  await expect.element(fold.getByText("Hide", { exact: true })).not.toBeInTheDocument();
  await fold.click();
  await expect.element(screen.getByText("Fixture plan")).toBeVisible();
  // An open fold says how to close it, as the post shows; its expanded state already says so.
  await expect.element(fold.getByText("Hide", { exact: true })).toBeVisible();
  await expect.element(fold).not.toHaveAccessibleName(/Hide/);
  const plan = screen.getByRole("link", { name: "Plan" });
  await expect.element(plan).toHaveAttribute("href", "https://example.test/plan");
  await expect.element(plan).toHaveAttribute("target", "_blank");
});

it("U18: lays subscriptions and site visits out for a 375 px screen", async () => {
  const before = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(375, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(before.width, before.height),
  };
  const subscription = (name: string) => ({
    name,
    description: "A subscription with a longer description",
    billingUrl: "https://example.test/plan",
  });
  await using screen = await render(
    <div className={styles["pulse-canvas"]}>
      <div className={styles["pulse-surface"]}>
        <WalletReport subscriptions={[subscription("First plan"), subscription("Second plan")]} />
      </div>
      <div className={styles["pulse-surface"]}>
        <AnalyticsReport sites={sites} />
      </div>
    </div>,
    { router: false }, // No navigation.
  );
  await screen.getByRole("button", { name: /^Subscriptions/ }).click();
  await expect.element(screen.getByText("First plan")).toBeVisible();
  const grid = screen.container.querySelector(`.${styles["pulse-subscriptions"]}`)!;
  expect(getComputedStyle(grid).gridTemplateColumns.split(" ")).toHaveLength(1);
  const visits = screen.container.querySelector(`.${styles["pulse-visits"]}`)!;
  expect(getComputedStyle(visits).minWidth).toBe("0px");
});

it("U8: shows requests against a daily cap", async () => {
  await using screen = await render(
    <GatewayReport
      rows={[
        {
          fingerprint: "12ab34cd",
          machine: "Fixture machine",
          route: "fixture",
          requests: 50,
          cap: 50,
          errors: 0,
        },
      ]}
    />,
    { router: false },
  ); // No navigation.
  await screen.getByRole("button", { name: /12ab34cd/ }).click();
  await expect.element(screen.getByText("50 / 50 requests")).toBeVisible();
});

it("U10: adds machine errors under the shared key", async () => {
  await using screen = await render(
    <GatewayReport
      rows={[
        {
          fingerprint: "12ab34cd",
          machine: "Fixture one",
          route: "fixture",
          requests: 50,
          cap: 50,
          errors: 3,
        },
        {
          fingerprint: "12ab34cd",
          machine: "Fixture two",
          route: "fixture",
          requests: 2,
          cap: 50,
          errors: 2,
        },
        {
          fingerprint: "34bc56de",
          machine: "Fixture three",
          route: "fixture",
          requests: 2,
          cap: 50,
          errors: 1,
        },
      ]}
    />,
    { router: false },
  ); // No navigation.
  await expect.element(screen.getByRole("button", { name: /12ab34cd.*5 errors/ })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /34bc56de.*1 error/ })).toBeVisible();
});
