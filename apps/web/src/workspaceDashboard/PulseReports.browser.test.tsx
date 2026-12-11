import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { AnalyticsReport, GatewayReport, LedgerReport, WalletReport } from "./PulseReports";
import { readPulseReport } from "./pulseFeed";

it("shows a seven-day curve, folds quiet sites, and expands subscriptions and past slots", async () => {
  await using screen = await render(
    <>
      <AnalyticsReport
        sites={[
          {
            domain: "demo.test",
            visitors: 10,
            pageviews: 20,
            today: 3,
            days: [1, 1, 0, 2, 1, 2, 3],
          },
          {
            domain: "quiet.test",
            visitors: 0,
            pageviews: 0,
            today: 0,
            days: [0, 0, 0, 0, 0, 0, 0],
          },
        ]}
      />
      <WalletReport
        wallets={[{ name: "Example", description: "Hosting credits", low: true }]}
        subscriptions={[
          {
            name: "Example Plan",
            description: "Subscription",
            billingUrl: "https://example.test/billing",
          },
        ]}
      />
      <LedgerReport
        slots={[{ id: "complete", device: "Test device", title: "Finished run", state: "recent" }]}
      />
    </>,
  );
  await expect.element(screen.getByRole("img", { name: "1, 1, 0, 2, 1, 2, 3" })).toBeVisible();
  const chart = screen.getByRole("img", { name: "1, 1, 0, 2, 1, 2, 3" }).element();
  const count = screen.getByText("10 visitors", { exact: true }).element();
  const gap = Number.parseFloat(getComputedStyle(count.parentElement!).columnGap);
  expect(count.getBoundingClientRect().left - chart.getBoundingClientRect().right).toBeCloseTo(
    gap,
    0,
  );

  await expect.element(screen.getByText("quiet.test")).not.toBeVisible();
  await screen.getByText("Zero visits in 7 days", { exact: false }).click();
  await expect.element(screen.getByText("quiet.test")).toBeVisible();
  await screen.getByText("Subscriptions & billing pages", { exact: false }).click();
  await expect
    .element(screen.getByRole("link", { name: "Plan" }))
    .toHaveAttribute("href", "https://example.test/billing");
  const summary = [...screen.container.querySelectorAll("summary")].find((node) =>
    node.textContent.startsWith("Recent"),
  );
  if (!summary) throw new Error("Missing recent test slots");
  await page.elementLocator(summary).click();
  expect(summary.parentElement).toHaveProperty("open", true);
  expect(summary.parentElement?.textContent).toContain("Finished run");
});

it("filters gateway data without exposing other machine groups", async () => {
  await using screen = await render(
    <GatewayReport
      rows={[
        { fingerprint: "12ab34cd", machine: "A", route: "alpha", requests: 4, cap: 100, errors: 1 },
        { fingerprint: "34bc56de", machine: "B", route: "beta", requests: 1, cap: 20, errors: 0 },
      ]}
    />,
  );
  await screen.getByRole("combobox").selectOptions(JSON.stringify(["machine", "A"]));
  expect([...screen.container.querySelectorAll("summary")].map((node) => node.textContent)).toEqual(
    ["12ab34cd"],
  );
  await screen.getByText("12ab34cd", { exact: true }).last().click();
  await expect.element(screen.getByText("4 / 100")).toBeVisible();
});

it("rejects malformed private feed data and leaves an absent channel offline", () => {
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
