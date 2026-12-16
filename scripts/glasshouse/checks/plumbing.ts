// L: how the dashboard plugs into T3.
import { appCheck, assert, recordCheck, sourceCheck } from "../harness.ts";
import { CHANGED_FILE } from "../fake-agent.ts";
import * as find from "../selectors.ts";
import { changedStockFiles, git, STOCK_COMMIT } from "../stack.ts";
import { devices, SIMULATOR } from "./pulse.ts";

const DASHBOARD = "apps/web/src/workspaceDashboard/";
const lines = (text: string) => text.split("\n").filter(Boolean);

/** Stock source files this checkout edits. Generated files, translations and tests are not source. */
function editedStockSources() {
  return lines(
    git(
      "diff",
      "--numstat",
      "--ignore-all-space",
      "--diff-filter=M",
      STOCK_COMMIT,
      "--",
      "apps",
      "packages",
    ),
  )
    .map((line) => {
      const [added = "0", removed = "0", path = ""] = line.split("\t");
      return { path, added: Number(added), removed: Number(removed) };
    })
    .filter(
      ({ path, added, removed }) =>
        added + removed > 0 && /\.(tsx?|css)$/.test(path) && !/\.test\.|\.gen\.ts$/.test(path),
    );
}

appCheck("plumbing/whole-t3-app", async (t) => {
  await t.open();
  await t.see(find.workspaceNav(t.page), "the dashboard's menu");
  await t.open(t.threadPath(t.world.threads.plain));
  await t.see(find.chatComposer(t.page), "T3's own chat composer");
  await t.see(t.page.getByRole("button", { name: "Copy message" }), "T3's own chat messages");
});

sourceCheck("plumbing/matching-tag", () => {
  const base = git("merge-base", "HEAD", STOCK_COMMIT).trim();
  assert(base === STOCK_COMMIT, "this branch does not start at the installed release");
  assert(
    changedStockFiles().length === 0,
    "the server the bundle talks to is not the installed one",
  );
});

sourceCheck("plumbing/one-folder", () => {
  const added = lines(
    git("diff", "--name-only", "--diff-filter=A", STOCK_COMMIT, "--", "apps/web/src"),
  ).filter((path) => path.endsWith(".tsx") && !path.startsWith(DASHBOARD));
  for (const path of added) {
    const isRoute = path.startsWith("apps/web/src/routes/");
    const length = lines(git("show", `HEAD:${path}`)).length;
    assert(isRoute && length <= 30, `${path} is a screen outside the dashboard's folder`);
  }
});

sourceCheck("plumbing/six-line-entry", () => {
  const importers = lines(git("grep", "-l", "workspaceDashboard", "--", "apps/web/src")).filter(
    (path) => !path.startsWith(DASHBOARD),
  );
  const entries = editedStockSources().filter(({ path }) => importers.includes(path));
  assert(entries.length === 1, `${entries.length} T3 files mount the dashboard, not 1`);
  const [entry] = entries;
  assert(entry && entry.added <= 6, `the entry adds ${entry?.added} lines to ${entry?.path}`);
});

sourceCheck("plumbing/two-stock-files", () => {
  const approved = new Set([
    "apps/web/src/components/ThreadNotificationCoordinator.logic.ts",
    "apps/web/src/components/ThreadNotificationCoordinator.tsx",
    "apps/web/src/hooks/useThreadActions.ts",
    "apps/web/src/routes/__root.tsx",
    "packages/client-runtime/src/state/threadCommands.ts",
    "packages/client-runtime/src/state/threadShell.ts",
  ]);
  const changes = lines(
    git(
      "diff",
      "--name-status",
      "--no-renames",
      "--diff-filter=a",
      STOCK_COMMIT,
      "--",
      "apps",
      "packages",
    ),
  );
  for (const change of changes) {
    const [kind, path = ""] = change.split("\t");
    assert(kind === "M", `unexpected stock change: ${change}`);
    if (/\.test\.(tsx?|m?js)$/.test(path) || path === "apps/web/src/routeTree.gen.ts") continue;
    if (/^apps\/(desktop|mobile|web)\/src\/i18n\/translations\/[^/]+\.json$/.test(path)) continue;
    assert(approved.has(path), `unexpected stock edit: ${path}`);
  }
});

sourceCheck("plumbing/stock-router", () => {
  const files = [
    "apps/web/src/appInit.tsx",
    "apps/web/src/routes/_chat.$environmentId.$threadId.tsx",
  ];
  for (const path of files) {
    assert(git("ls-tree", "HEAD", path).trim(), `${path} is gone`);
    assert(!git("diff", "--name-only", STOCK_COMMIT, "--", path), `${path} is not T3's own`);
  }
  assert(
    /createHashHistory\(/.test(git("show", `HEAD:${files[0]}`)),
    "the desktop has no hash router",
  );
});

recordCheck("plumbing/private-https-feeds", ({ feedsConfigured }) => {
  assert(feedsConfigured, "the bundle to install names no private HTTPS feed");
});

appCheck("plumbing/feedless-says-offline", async (t) => {
  const main = find.main(t.page);
  t.withoutFeeds();
  await t.wire(devices(t));
  await t.open();
  await t.see(find.card(t.page, t.world.threads.command.title), "Home's cards without a feed");
  await t.open(t.spacePath(t.world.projects.borealis));
  await t.click(find.spaceTab(t.page, "Files"), "the Files tab");
  // Without a feed there are still the files an agent changed.
  await t.see(
    main.getByText(CHANGED_FILE).or(main.getByText(/unavailable|offline|not connected/i)),
    "files, or that they are offline",
  );
  await t.open("/pulse");
  for (const tab of ["Devices", "Wallets"]) {
    await t.click(find.pulseTab(t.page, tab), `Pulse's ${tab} tab`);
    await t.see(main.getByText(/offline|not connected/i), `that ${tab} is offline`);
  }
  await t.click(find.pulseTab(t.page, "Devices"), "Pulse's Devices tab");
  await t.see(main.getByText(SIMULATOR), "the simulators, which need no feed");
});
