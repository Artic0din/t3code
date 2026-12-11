// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalDate:off -- A command-line script.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type { Page } from "playwright-core";

import { connectBackend } from "./backend.ts";
import { launchBrowser, openContext } from "./browser.ts";
import { candidate, decisionFeed, pulseFeed, spaceFeed } from "./feeds.ts";
import { givenFolder, lockCheckout, REPO, STATE_DIR, supervised } from "./isolation.ts";
import { pairSecondMachine } from "./second-machine.ts";
import { seed, type World } from "./seed.ts";
import * as find from "./selectors.ts";
import { buildBundle, startStack, type Stack } from "./stack.ts";

const USAGE = `node scripts/glasshouse/app.ts [options]
  --dist <folder>         serve this built web app instead of building one
  --no-feeds              serve it without the fixture feeds
  --screenshots <folder>  save light and dark pictures there and stop; outside the repository
  --headless              show no browser window`;

function serveFeeds({ feeds }: Stack, { projects, threads }: World) {
  const { plain, borealisLead } = threads;
  const scope = {
    environmentId: plain.environmentId,
    projectId: plain.projectId,
    threadId: plain.threadId,
  };
  const lead = { ...scope, projectId: borealisLead.projectId, threadId: borealisLead.threadId };
  feeds.set("decisions", () =>
    decisionFeed([
      candidate(scope, {
        id: "opening",
        title: "Pick an opening",
        summary: "Two openings are ready for the launch post.",
        options: [
          { label: "First idea", instruction: "Open the post with the first idea" },
          { label: "Second idea", instruction: "Open the post with the second idea" },
        ],
      }),
      candidate(lead, {
        id: "email",
        title: "Send the beta email",
        kind: "draft",
        draftText: "Dear team, the beta opens on Monday.",
      }),
      candidate(scope, {
        id: "form",
        title: "Sign the form",
        kind: "personal-action",
        owner: "personal",
      }),
    ]),
  );
  feeds.set("feedback", () => ({ result: "created" }));
  feeds.set("space", ({ url }) => {
    const id = url.searchParams.get("projectId");
    const project = Object.values(projects).find((entry) => entry.projectId === id);
    return project ? spaceFeed(project) : {};
  });
  feeds.set("pulse", () => pulseFeed(scope));
  feeds.set("friday", () => scope);
}

async function takePictures(page: Page, stack: Stack, world: World, folder: string) {
  const { atlas } = world.projects;
  const { plain } = world.threads;
  const space = `/spaces/${atlas.environmentId}/${atlas.projectId}`;
  NodeFS.mkdirSync(folder, { recursive: true });
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const shoot = async (name: string) => {
      await page.waitForTimeout(1_000);
      await page.screenshot({ path: NodePath.join(folder, `${name}-${colorScheme}.png`) });
    };
    const open = async (path: string) => {
      await page.goto(stack.origin + path);
      await find.spaceRow(page, "Atlas").waitFor({ timeout: 20_000 });
    };
    await open("/");
    await shoot("home");
    await open(space);
    await shoot("space");
    await find.spaceTab(page, "Files").click();
    await shoot("space-files");
    await open("/pulse");
    for (const tab of ["All", "Machines", "Devices", "Usage", "Wallets", "Analytics", "Shipping"]) {
      await find.pulseTab(page, tab).click();
      await shoot(`pulse-${tab.toLowerCase()}`);
    }
    await open(`/${plain.environmentId}/${plain.threadId}`);
    await find.chatComposer(page).waitFor({ timeout: 20_000 });
    await shoot("chat");
  }
}

export async function main(args: ReadonlyArray<string>): Promise<number> {
  const { values: given } = NodeUtil.parseArgs({
    args: [...args].filter((arg) => arg !== "--"),
    options: {
      dist: { type: "string" },
      "no-feeds": { type: "boolean", default: false },
      screenshots: { type: "string" },
      headless: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (given.help) {
    console.log(USAGE);
    return 0;
  }
  const folder = givenFolder(given.screenshots);
  const givenDist = givenFolder(given.dist);
  if (folder === REPO || folder?.startsWith(REPO + NodePath.sep)) {
    console.error("The repository is public: save the screenshots outside of it.");
    return 2;
  }

  const kind = given["no-feeds"] ? "plain" : "fixture";
  let running: Stack | undefined;
  await supervised(async (started) => {
    started.defer(lockCheckout());
    const dist = givenDist ?? buildBundle(kind);
    const stack = await startStack({ fixture: dist, plain: dist }, started);
    running = stack;
    stack.served.kind = kind;
    const backend = await connectBackend(stack);
    started.defer(backend.close);
    const world = await seed(backend);
    if (kind === "fixture") serveFeeds(stack, world);
    const browser = await launchBrowser({ headless: given.headless || folder !== undefined });
    started.defer(() => browser.close());
    const context = await openContext(browser, stack, { viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const second = await pairSecondMachine(page, stack);
    await second.stop();
    await page.goto(stack.origin);
    if (folder) {
      await takePictures(page, stack, world, folder);
      console.log(`Saved the pictures in ${folder}`);
      return;
    }
    console.log(`The app is at ${stack.origin}`);
    if (!givenDist) {
      // Signed in and paired, for a script that wants its own browser. Nothing would keep that
      // browser from the private feeds of a given bundle.
      const state = NodePath.join(STATE_DIR, "browser.json");
      await context.storageState({ path: state, indexedDB: true });
      console.log(`A signed-in browser state for Playwright: ${state}`);
    }
    console.log("Ctrl-C stops it.");
    await new Promise((resolve) => browser.on("disconnected", resolve));
  });
  const breaches = [...(running?.watch.breaches ?? [])];
  if (breaches.length > 0) {
    console.error(`NOT ISOLATED: ${breaches.join("; ")}`);
    return 1;
  }
  return 0;
}
