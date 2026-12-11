// The browser, which reaches nothing but the servers of its own run: a given bundle can know the
// owner's real feeds.
import {
  chromium,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type LaunchOptions,
} from "playwright-core";

import { FIXTURE_FEED_ORIGIN } from "./feeds.ts";
import type { Stack } from "./stack.ts";

export const launchBrowser = (options: LaunchOptions = {}): Promise<Browser> =>
  chromium.launch({
    ...options,
    // Playwright would exit on a signal, and leave the app's server behind.
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    // Below every way a page has to send something.
    args: [
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      // The headless shell knows only the first name of this switch, and Chromium only the second.
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      "--webrtc-ip-handling-policy=disable_non_proxied_udp",
    ],
  });

/** Opens a signed-in browser whose feeds are the fixtures. */
export async function openContext(
  browser: Browser,
  stack: Pick<Stack, "feeds" | "hosts" | "served" | "signIn">,
  options: BrowserContextOptions,
): Promise<BrowserContext> {
  const context = await browser.newContext({ ...options, serviceWorkers: "block" });
  const isOutside = ({ host, protocol }: URL) =>
    /^(http|ws)s?:$/.test(protocol) && !stack.hosts.has(host);
  await context.route(isOutside, (route) => route.abort("blockedbyclient"));
  await context.routeWebSocket(isOutside, (socket) => socket.close());
  await context.route(`${FIXTURE_FEED_ORIGIN}/**`, async (route) => {
    if (stack.served.kind === "plain") return route.abort("blockedbyclient");
    const request = route.request();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const answer = stack.feeds.answer({
      method: request.method(),
      url: new URL(request.url()),
      body: request.postData() ?? "",
    });
    await route.fulfill({
      status: answer.status,
      headers: { ...headers, "content-type": answer.type },
      body: answer.body,
    });
  });
  await context.addCookies([...(await stack.signIn())]);
  return context;
}
