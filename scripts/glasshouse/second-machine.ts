// oxlint-disable effecttsgo/node-builtin-import -- A child process of one run.
// Another machine: a second T3 server that the page is paired with and that can go offline.
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import type { Page } from "playwright-core";

import { assertOutsideLiveInstall, STATE_DIR } from "./isolation.ts";
import { freePort, InfrastructureError, spawnServer, type Stack } from "./stack.ts";

/** Pairs the page with a second machine. `stop` takes that machine offline. */
export async function pairSecondMachine(page: Page, stack: Stack) {
  const home = NodePath.join(STATE_DIR, "second-home");
  assertOutsideLiveInstall(home);
  const { prepareHome } = await import("../scenarios/start-app.ts");
  const { runPromise } = await import("../scenarios/t3.ts");
  await runPromise(prepareHome(home));
  const port = await freePort();
  const host = `127.0.0.1:${port}`;
  const { server, stop } = spawnServer({
    name: "The second machine",
    home,
    port,
    origin: stack.origin,
    stdio: ["ignore", "pipe", "inherit"],
    watch: stack.watch,
  });
  stack.started.defer(stop);
  stack.hosts.add(host);
  try {
    const code = await new Promise<string>((resolve, reject) => {
      server.once("exit", () => reject(new Error("it ended")));
      NodeReadline.createInterface({ input: server.stdout! }).on("line", (line) => {
        const found = /^Token:\s*(\S+)/.exec(line)?.[1];
        if (found) resolve(found);
      });
    });
    await page.goto(`${stack.origin}/settings/connections`);
    await page.getByRole("button", { name: "Add environment" }).click({ timeout: 15_000 });
    const dialog = page
      .getByRole("dialog")
      .filter({ has: page.getByPlaceholder("backend.example.com") });
    await dialog.getByPlaceholder("backend.example.com").fill(`http://${host}`);
    await dialog.getByPlaceholder("PAIRCODE").fill(code);
    await dialog.getByRole("button", { name: "Add environment" }).click();
    await dialog.waitFor({ state: "hidden", timeout: 30_000 });
  } catch (error) {
    await stop();
    throw new InfrastructureError(`The second machine did not pair: ${error}`);
  }
  return { stop };
}
