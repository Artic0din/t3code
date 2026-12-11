// @effect-diagnostics globalDate:off -- Feed times are relative to the run.
// U: Pulse.
import type { Project } from "../backend.ts";
import { FIXTURE_FEED_ORIGIN, pulseFeed } from "../feeds.ts";
import { appCheck, assert, feedCheck, type Tools, type Wire } from "../harness.ts";
import { pairSecondMachine } from "../second-machine.ts";
import { PULL_REQUEST } from "../seed.ts";
import * as find from "../selectors.ts";
import { InfrastructureError } from "../stack.ts";

const TABS = ["All", "Machines", "Devices", "Usage", "Wallets", "Analytics", "Shipping"];

const fixture = (t: Tools) => pulseFeed(t.world.threads.plain);
const serve = (t: Tools, feed: object = fixture(t)) => t.feeds.set("pulse", () => feed);

/** A feed whose every section shows `name`. */
function named(t: Tools, name: string) {
  const feed = fixture(t);
  return {
    ...feed,
    ledger: feed.ledger.map((slot) => ({ ...slot, title: name })),
    sites: feed.sites.map((site) => ({ ...site, domain: name })),
    wallets: feed.wallets.map((wallet) => ({ ...wallet, name })),
    services: feed.services.map((service) => ({ ...service, name })),
    gateway: feed.gateway.map((row) => ({ ...row, route: name })),
  };
}

async function openPulse(t: Tools, tab: string) {
  await t.open("/pulse");
  await t.click(find.pulseTab(t.page, tab), `the ${tab} tab`);
}

const main = (t: Tools) => find.main(t.page);

/** The smallest part of the page that says all of `texts`, such as one row. */
const part = (t: Tools, ...texts: ReadonlyArray<string | RegExp>) =>
  texts
    .reduce((found, text) => found.filter({ hasText: text }), main(t).locator("div, li, section"))
    .last();

/** Opens every collapsed row that mentions `text`. */
async function unfold(t: Tools, text: string | RegExp) {
  const toggle = main(t).locator("summary, button[aria-expanded]").filter({ hasText: text });
  await t.click(toggle, `the collapsed row ${text}`);
}

/** Changes the value the server sends for the request `tag`. */
const answer =
  (tag: string, change: (value: Record<string, unknown>) => object): Wire["down"] =>
  (frame, request) => {
    if (request?.tag !== tag) return frame;
    if (Array.isArray(frame.values)) return { ...frame, values: frame.values.map(change) };
    const exit = frame.exit as { _tag?: string; value?: Record<string, unknown> } | undefined;
    if (exit?._tag !== "Success") return frame;
    return { ...frame, exit: { ...exit, value: change(exit.value ?? {}) } };
  };

feedCheck("pulse/seven-tabs-with-alerts", async (t) => {
  const feed = fixture(t);
  serve(t, {
    ...feed,
    gateway: feed.gateway.map((row) => ({ ...row, requests: row.cap, errors: 5 })),
  });
  await t.open("/pulse");
  const nav = main(t).getByRole("navigation", { name: "Pulse sections" });
  const names = (await find.controlNames(nav)).map((name) => name.replaceAll(/[^A-Za-z]/g, ""));
  assert(names.join() === TABS.join(), `the tabs are ${names.join(", ")}`);
  for (const [tab, count] of [
    ["Devices", "2"],
    ["Wallets", "1"],
    ["Analytics", "3"],
  ] as const) {
    await t.see(find.pulseTab(t.page, tab).getByText(count, { exact: true }), `${count} on ${tab}`);
  }
  // An alert is a coloured dot, or words for one.
  const hasAlert = (tab: string) =>
    find.pulseTab(t.page, tab).evaluate((node) =>
      [...node.querySelectorAll("*")].some((dot) => {
        if (/alert|attention|low|problem/i.test(dot.getAttribute("aria-label") ?? "")) return true;
        const { width } = dot.getBoundingClientRect();
        const { backgroundColor } = getComputedStyle(dot);
        const isPainted = !/^(transparent|rgba\(.*, 0\))$/.test(backgroundColor);
        return dot.textContent === "" && isPainted && width > 2 && width < 14;
      }),
    );
  assert(await hasAlert("Wallets"), "a low balance raises no alert on Wallets");
  assert(await hasAlert("Usage"), "a gateway at its cap raises no alert on Usage");
  assert(!(await hasAlert("Machines")), "Machines raises an alert for nothing");
});

/** What a tab shows: the Pulse feed, or what the server answers these requests. */
const SOURCES = [
  { tab: "All", feed: true, asks: ["device.list", "server.getUsageSummary", "pullRequests.list"] },
  { tab: "Devices", feed: true, asks: ["device.list"] },
  { tab: "Usage", feed: true, asks: ["server.getUsageSummary"] },
  { tab: "Wallets", feed: true, asks: [] },
  { tab: "Analytics", feed: true, asks: [] },
  { tab: "Shipping", feed: false, asks: ["pullRequests.list"] },
  { tab: "Machines", feed: false, asks: [] },
] as const;
/** What asks a machine afresh. Nothing else tells, since the page is told of every change. */
const ASK_MACHINE = "server.getHostResources";

appCheck("pulse/time-and-refresh", async (t) => {
  const asked = new Set<unknown>();
  const { up, down } = devices(t);
  await t.wire({
    down,
    up: (frame) => {
      if (frame._tag === "Request") asked.add(frame.tag);
      return up?.(frame);
    },
  });
  t.withoutFeeds();
  await t.open("/pulse");
  const refresh = main(t).getByRole("button", { name: "Refresh Pulse" });
  const time = main(t).getByText(/\d{1,2}:\d{2}/);
  for (const tab of TABS) {
    await t.click(find.pulseTab(t.page, tab), `the ${tab} tab`);
    await t.see(time, `the time on ${tab}`);
    await t.see(refresh, `Refresh on ${tab}`);
  }

  t.stack.served.kind = "fixture";
  for (const { tab, feed, asks } of SOURCES) {
    const [before, after] = [`Old news on ${tab}`, `Fresh news on ${tab}`];
    const seeAsked = (tags: ReadonlyArray<string>, when: string) =>
      t.eventually(
        () => tags.every((tag) => asked.has(tag)),
        `${tab} does not ask for its data ${when}`,
        10_000,
      );
    const news = (text: string) => main(t).getByText(text).filter({ visible: true });
    serve(t, named(t, before));
    asked.clear();
    await openPulse(t, tab);
    if (feed) await t.see(news(before), `the feed on ${tab}`);
    await seeAsked(asks, "when it opens");
    // Whatever it asks while it opens is no answer to the click.
    await t.pause(1_000);
    asked.clear();
    serve(t, named(t, after));
    await t.click(refresh, `Refresh on ${tab}`);
    if (feed) await t.see(news(after), `the refreshed feed on ${tab}`);
    const showsMachines = tab === "All" || tab === "Machines";
    await seeAsked(showsMachines ? [...asks, ASK_MACHINE] : asks, "on Refresh");
  }

  // Five minutes on, a machine that answers is seen now.
  await t.page.clock.install();
  await openPulse(t, "Machines");
  const clock = async () => /\d{1,2}:\d{2}/.exec(await time.first().innerText())?.[0];
  await t.see(time, "the time on Machines");
  await t.page.clock.fastForward("05:00");
  await t.pause(1_000);
  const old = await clock();
  await t.click(refresh, "Refresh on Machines");
  await t.eventually(
    async () => (await clock()) !== old,
    `five minutes on, Refresh leaves the time on Machines at ${old}`,
  );
});

feedCheck("pulse/phone", async (t) => {
  serve(t);
  await openPulse(t, "Devices");
  const phone = part(t, "Test phone", "83%");
  for (const text of ["Test phone", "Locked", "83%", "Notes", "Smoke test passed"]) {
    await t.see(phone.getByText(text), `the phone's "${text}"`);
  }
});

const LOCAL = "local";
const REMOTE = "bench";
export const SIMULATOR = "Pocket One";

/** Two machines' simulators, one of which a chat is using. */
export function devices(t: Tools): Wire {
  const { plain } = t.world.threads;
  const device = (hostId: string, id: string, platform: string, name: string, booted: boolean) => ({
    hostId,
    id,
    platform,
    name,
    version: "1",
    booted,
    physical: false,
  });
  return {
    // The real server would go looking for real devices.
    up: (frame) =>
      /device/i.test(String(frame.tag)) && frame.tag !== "subscribeDeviceState" ? null : frame,
    down: answer("subscribeDeviceState", (state) => {
      const [host] = (state.hosts ?? []) as object[];
      if (!host) throw new InfrastructureError("The server reports no device host.");
      return {
        ...state,
        hostStatus: "ready",
        hostStatuses: { [LOCAL]: { status: "ready" }, [REMOTE]: { status: "ready" } },
        hosts: [
          { ...host, id: LOCAL },
          { ...host, id: REMOTE, kind: "ssh", label: "Bench Mac" },
        ],
        devices: [
          device(LOCAL, "sim-1", "ios", SIMULATOR, true),
          device(LOCAL, "sim-2", "android", "Pocket Two", false),
          device(REMOTE, "sim-3", "ios", "Bench Tablet", true),
        ],
        sessions: [
          {
            threadId: plain.threadId,
            hostId: LOCAL,
            deviceId: "sim-1",
            platform: "ios",
            openedAt: new Date().toISOString(),
          },
        ],
        revision: 1_000,
      };
    }),
  };
}

appCheck("pulse/simulators-across-machines", async (t) => {
  await t.wire(devices(t));
  await openPulse(t, "Devices");
  for (const text of [SIMULATOR, "Pocket Two", "Bench Mac", "Bench Tablet"]) {
    await t.see(main(t).getByText(text), `"${text}"`);
  }
});

appCheck("pulse/holder-opens-thread", async (t) => {
  const { plain } = t.world.threads;
  await t.wire(devices(t));
  await openPulse(t, "Devices");
  await t.click(
    part(t, SIMULATOR, plain.title).getByRole("link", { name: plain.title }),
    "the chat that uses the simulator",
  );
  await t.page.waitForURL(`**${t.threadPath(plain)}`);
});

feedCheck("pulse/device-ledger", async (t) => {
  serve(t);
  await openPulse(t, "Devices");
  await t.see(part(t, "Login smoke test", /active/i), "the active test slot");
  await t.see(part(t, "Paywall check", /queued/i), "the queued test slot");
  await unfold(t, /recent/i);
  await t.see(main(t).getByText("Old onboarding run"), "the past test slot");
  await t.click(part(t, "Login smoke test", /active/i).getByRole("link"), "the slot's chat");
  await t.page.waitForURL(`**${t.threadPath(t.world.threads.plain)}`);
});

appCheck("pulse/spend-and-shares", async (t) => {
  const bucket = (day: unknown, model: string, costUsd: number, output: number) => ({
    day,
    provider: "codex",
    model,
    costUsd,
    cacheSavingsUsd: 0,
    costSource: "modelPriced",
    records: 1,
    unpricedRecords: 0,
    sessions: 1,
    totals: {
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: output,
      reasoningTokens: 0,
    },
  });
  await t.wire({
    down: answer("server.getUsageSummary", (summary) => ({
      ...summary,
      revision: "glasshouse",
      sources: [
        {
          fingerprint: {
            hostId: "host",
            provider: "codex",
            resolvedHomePath: "/agent",
            volumeId: "1",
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
        bucket(summary.untilDay, "model-one", 30, 3_000_000),
        bucket(summary.untilDay, "model-two", 10, 1_000_000),
      ],
    })),
  });
  await openPulse(t, "Usage");
  await t.see(main(t).getByText(/^\$40(\.00)?$/), "the spend");
  await t.see(main(t).getByText(/^4(\.0)?\s?M$/i), "the tokens");
  const first = part(t, "model-one", /75(\.0)?\s?%/);
  await t.see(first, "a model's share of the spend");
  await t.see(part(t, "model-two", /25(\.0)?\s?%/), "the other model's share");
});

feedCheck("pulse/requests-against-cap", async (t) => {
  serve(t);
  await openPulse(t, "Usage");
  await unfold(t, "1a2b3c4d");
  await t.see(main(t).getByText(/\b40\s?(\/|of)\s?500\b/), "requests against the daily cap");
});

feedCheck("pulse/top-models-by-route", async (t) => {
  serve(t);
  await openPulse(t, "Usage");
  await t.see(main(t).getByText(/top models/i), "the top models");
  await unfold(t, "fast-route");
  await unfold(t, "deep-route");
  let shown: string[] = [];
  const wanted = ["deep-route deep-two deep-one", "fast-route swift-two swift-one"];
  await t
    .eventually(async () => {
      const [list = ""] = /top models[^]*/i.exec(await main(t).innerText()) ?? [];
      const words = list.match(/(fast|deep)-route|(swift|deep)-(one|two)/g) ?? [];
      shown = words
        .join(" ")
        .split(/ (?=fast-route|deep-route)/)
        .toSorted();
      return shown.join() === wanted.join();
    }, "")
    .catch(() => undefined);
  assert(shown.join() === wanted.join(), `the models of each route rank as ${shown.join(", ")}`);
});

feedCheck("pulse/errors-by-key", async (t) => {
  serve(t);
  await openPulse(t, "Usage");
  await unfold(t, "1a2b3c4d");
  // Machines that share a key sit under that key, each with its errors.
  await t.see(
    part(t, "Desk", /errors?/).getByText(/^2 errors?$/),
    "the errors of the first machine",
  );
  await t.see(
    part(t, "Shelf", /errors?/).getByText(/^0 errors?$/),
    "the errors of the second machine",
  );
  assert(
    !(await main(t).getByText("Cabin").last().isVisible()),
    "another key's machine is there too",
  );
});

feedCheck("pulse/gateway-filter", async (t) => {
  serve(t);
  await openPulse(t, "Usage");
  const filter = main(t).getByRole("combobox", { name: /filter gateway/i });
  await t.see(filter, "the gateway filter");
  const key = (text: string) =>
    main(t).locator("summary, button[aria-expanded]").filter({ hasText: text });
  for (const [choice, stays, goes] of [
    ["Cabin", "9f8e7d6c", "1a2b3c4d"],
    ["deep-route", "1a2b3c4d", "9f8e7d6c"],
    ["9f8e7d6c", "9f8e7d6c", "1a2b3c4d"],
  ] as const) {
    await filter.selectOption({ label: choice });
    await t.see(key(stays), `${stays} under ${choice}`);
    await t.gone(key(goes), `${goes} under ${choice}`);
  }
});

feedCheck("pulse/short-fingerprints", async (t) => {
  const long = "0123456789abcdef0123456789abcdef";
  const feed = fixture(t);
  serve(t);
  await openPulse(t, "Usage");
  await t.see(main(t).getByText("1a2b3c4d").last(), "a key's fingerprint");
  serve(t, { ...feed, gateway: [...feed.gateway, { ...feed.gateway[0]!, fingerprint: long }] });
  await openPulse(t, "Usage");
  await t.pause(1_000);
  const text = await t.page.evaluate(() => document.documentElement.innerHTML);
  assert(!text.includes(long.slice(0, 9)), "more than 8 characters of a key reach the page");
});

feedCheck("pulse/site-rows", async (t) => {
  serve(t);
  await openPulse(t, "Analytics");
  for (const domain of ["alpha.example", "beta.example"]) {
    const site = part(t, domain, "visitors");
    await t.see(site, domain);
    await t.see(
      site.locator("svg").filter({ has: t.page.locator("polyline, path") }),
      "its sparkline",
    );
    const mark = site.locator("img").or(site.getByText(domain[0]!.toUpperCase(), { exact: true }));
    await t.see(mark, "its icon or monogram");
  }
});

feedCheck("pulse/analytics-totals", async (t) => {
  serve(t);
  await openPulse(t, "Analytics");
  for (const [label, total] of [
    [/visitors/i, "151"],
    [/pageviews/i, "384"],
    [/today/i, "20"],
  ] as const) {
    await t.see(part(t, label, new RegExp(`(^|\\D)${total}$`)), `${total} ${label}`);
  }
});

feedCheck("pulse/quiet-sites", async (t) => {
  serve(t);
  await openPulse(t, "Analytics");
  const quiet = main(t).getByText("quiet.example", { exact: true });
  await t.see(main(t).getByText("alpha.example"), "a busy site");
  assert(!(await quiet.isVisible()), "a quiet site takes a row");
  await unfold(t, /zero|quiet/i);
  await t.see(quiet, "the quiet site");
});

appCheck("pulse/no-favicon-leak", async (t) => {
  const asked: string[] = [];
  t.page.on("request", (request) => asked.push(request.url()));
  serve(t);
  await openPulse(t, "Analytics");
  await t.see(main(t).getByText("alpha.example"), "a site");
  await t.pause(1_000);
  const hosts = [t.stack.origin, FIXTURE_FEED_ORIGIN].map((origin) => new URL(origin).host);
  const leaks = asked.filter(
    (url) => /alpha\.example|beta\.example|favicon/.test(url) && !hosts.includes(new URL(url).host),
  );
  assert(
    leaks.length === 0,
    `sites are named to ${leaks.map((url) => new URL(url).host).join(", ")}`,
  );
});

feedCheck("pulse/low-credit", async (t) => {
  serve(t);
  await openPulse(t, "Wallets");
  const wallet = part(t, "Example API", /low/i);
  await t.see(wallet.getByText(/^low$/i), "the low balance");
  const href = await wallet.getByRole("link").first().getAttribute("href");
  assert(href === "https://billing.example/api", "there is no link to its billing page");
  assert(
    (await part(t, "Example Hosting", /active|low/i)
      .getByText(/^low$/i)
      .count()) === 0,
    "a full one is low too",
  );
});

feedCheck("pulse/subscriptions-fold", async (t) => {
  serve(t);
  await openPulse(t, "Wallets");
  const subscription = main(t).getByText("Example Suite");
  await t.see(main(t).getByText("Example API"), "the wallets");
  assert(!(await subscription.isVisible()), "subscriptions are not folded");
  await unfold(t, /subscriptions/i);
  await t.see(subscription, "the subscription");
});

feedCheck("pulse/crashed-services", async (t) => {
  serve(t);
  await openPulse(t, "All");
  await t.see(part(t, "mailer", /crashed/i), "the service that crashed");
  await t.see(part(t, "indexer", /running/i), "the service that runs");
  assert(
    (await part(t, "indexer")
      .getByText(/crashed/i)
      .count()) === 0,
    "both crashed",
  );
});

appCheck("pulse/one-fold-style", async (t) => {
  serve(t);
  await openPulse(t, "All");
  const rows = [
    ["1a2b3c4d", /\b40\s?(\/|of)\s?500\b/],
    ["9f8e7d6c", /\b7\s?(\/|of)\s?100\b/],
    ["fast-route", "swift-one"],
    ["deep-route", "deep-one"],
    [/subscriptions/i, "Example Suite"],
    [/zero|quiet/i, "quiet.example"],
    [/^\s*recent/i, "Old onboarding run"],
  ] as const;
  await t.see(main(t).getByText(/subscriptions/i), "Pulse");
  await t.see(main(t).getByText("alpha.example"), "the feed");
  for (const [name, inside] of rows) {
    const toggle = main(t)
      .locator("summary, button[aria-expanded]")
      .filter({ hasText: name })
      .first();
    await t.see(toggle, `the collapsed row ${name}`);
    const chevron = await toggle.evaluate((node) =>
      [...node.querySelectorAll("svg")].some((icon) => icon.getBoundingClientRect().width > 0),
    );
    assert(chevron, `the collapsed row ${name} has no chevron of its own`);
    const content = main(t).getByText(inside);
    await t.gone(content, `what the collapsed row ${name} holds`);
    await t.click(toggle, `the collapsed row ${name}`);
    await t.see(content, `what the opened row ${name} holds`);
    await t.click(toggle, `the opened row ${name}`);
    await t.gone(content, `what the closed row ${name} holds`);
  }
});

appCheck("pulse/machines", async (t) => {
  await t.open();
  const second = await pairSecondMachine(t.page, t.stack);
  try {
    await openPulse(t, "Machines");
    const rows = main(t).getByText("Scenario", { exact: true });
    await t.eventually(
      async () => (await rows.count()) === 2,
      "it does not list both machines",
      15_000,
    );
    const connected = main(t).getByText("Connected", { exact: true });
    await t.eventually(
      async () => (await connected.count()) === 2,
      "not both are connected",
      15_000,
    );
  } finally {
    await second.stop();
  }
  await t.see(main(t).getByText("Offline", { exact: true }), "that a machine went offline", 30_000);
  await t.see(main(t).getByText("Connected", { exact: true }), "the machine that is still there");
});

appCheck("pulse/shipping", async (t) => {
  const title = "Nobody linked this one";
  const { atlas, borealis } = t.world.projects;
  const now = new Date().toISOString();
  const listed = (project: Project, number: number, title: string) => ({
    provider: "github",
    host: "github.com",
    projectId: project.projectId,
    projectTitle: project.title,
    repository: "example/demo",
    number,
    title,
    url: `https://github.com/example/demo/pull/${number}`,
    author: null,
    headBranch: `change-${number}`,
    baseBranch: "main",
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    additions: 5,
    deletions: 1,
    createdAt: now,
    updatedAt: now,
    viewerReviewRequested: false,
    labels: [],
  });
  await t.wire({
    down: answer("pullRequests.list", (list) => ({
      ...list,
      viewers: { "github.com": "alex" },
      providers: [
        {
          host: "github.com",
          kind: "github",
          searchesOnHost: true,
          projectCount: 1,
          configured: true,
          detail: null,
        },
      ],
      // All that is open, so also what a chat is linked to.
      entries: [
        listed(borealis, PULL_REQUEST.number, PULL_REQUEST.title),
        listed(atlas, 77, title),
      ],
    })),
  });
  // T3's own page shows it, so a Pulse that does not is at fault.
  await t.open();
  await t.page.goto(`${t.stack.origin}/pull-requests`);
  await t.page
    .getByText(title)
    .first()
    .waitFor({ timeout: 10_000 })
    .catch((cause: unknown) => {
      throw new InfrastructureError("T3's own list does not show the test's pull request.", {
        cause,
      });
    });
  await openPulse(t, "Shipping");
  for (const [shown, what] of [
    [PULL_REQUEST.title, "a pull request a chat is linked to"],
    [title, "a pull request that no chat is linked to"],
  ] as const) {
    await t.see(main(t).getByText(shown), what);
    assert((await main(t).getByText(shown).count()) === 1, `shown twice: ${what}`);
  }
});
