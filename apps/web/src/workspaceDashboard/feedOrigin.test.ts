import { expect, it, vi } from "vite-plus/test";

import { readFeedOrigin } from "./feedOrigin";

const own = "t3code://app";

async function origin(answer: () => Response | Promise<Response>) {
  return readFeedOrigin(
    own,
    vi.fn<typeof fetch>().mockImplementation(async () => answer()),
  );
}

it("uses the private HTTPS address in this install's settings file", async () => {
  expect(await origin(() => Response.json({ version: 1, origin: "https://feeds.test:8443" }))).toBe(
    "https://feeds.test:8443",
  );
});

it("stays on the app's own address without a settings file", async () => {
  expect(await origin(() => new Response(null, { status: 404 }))).toBe(own);
  // A web server can answer a missing file with the app's own page.
  const page = { headers: { "content-type": "text/html; charset=utf-8" } };
  expect(await origin(() => new Response("<!doctype html>", page))).toBe(own);
});

it("doesn't settle on an address it couldn't read", async () => {
  expect(await origin(() => Promise.reject(new Error("offline")))).toBeNull();
  expect(await origin(() => new Response("{"))).toBeNull();
  const settings = { version: 1, origin: "https://feeds.test" };
  for (const status of [204, 403, 500, 503]) {
    const body = status === 204 ? null : JSON.stringify(settings);
    expect(await origin(() => new Response(body, { status }))).toBeNull();
  }
  expect(await origin(() => Response.json({ ...settings, version: 2 }))).toBeNull();
  for (const value of [
    "http://feeds.test",
    "https://feeds.test/",
    "https://feeds.test/path",
    "https://user:pass@feeds.test",
    "//feeds.test",
    "javascript:alert(1)",
    "",
    5,
  ]) {
    expect(await origin(() => Response.json({ ...settings, origin: value }))).toBeNull();
  }
});
