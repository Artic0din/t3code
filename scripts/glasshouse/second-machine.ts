// Another machine: a second T3 server that the page is paired with and that can go offline.
import type { Page } from "playwright-core";

import { assertOutsideLiveInstall } from "./isolation.ts";
import { InfrastructureError, type Stack } from "./stack.ts";

/** Pairs the page with a second machine. `stop` takes that machine offline. */
export async function pairSecondMachine(page: Page, stack: Stack) {
  const { SECOND_HOME, startSecondServer } = await import("../scenarios/second-server.ts");
  assertOutsideLiveInstall(SECOND_HOME);
  const server = startSecondServer(stack.origin);
  try {
    const { host, token } = await server.ready;
    await page.goto(`${stack.origin}/settings/connections`);
    await page.getByRole("button", { name: "Add environment" }).click({ timeout: 15_000 });
    const dialog = page
      .getByRole("dialog")
      .filter({ has: page.getByPlaceholder("backend.example.com") });
    await dialog.getByPlaceholder("backend.example.com").fill(host);
    await dialog.getByPlaceholder("PAIRCODE").fill(token);
    await dialog.getByRole("button", { name: "Add environment" }).click();
    await dialog.waitFor({ state: "hidden", timeout: 30_000 });
  } catch (error) {
    await server.stop().catch(() => undefined);
    throw new InfrastructureError(`The second machine did not pair: ${error}`);
  }
  return { stop: () => server.stop() };
}
