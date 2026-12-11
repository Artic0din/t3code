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

it("stays on the app's own address without a valid settings file", async () => {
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
    expect(await origin(() => Response.json({ version: 1, origin: value }))).toBe(own);
  }
  expect(await origin(() => Response.json({ version: 2, origin: "https://feeds.test" }))).toBe(own);
  expect(await origin(() => new Response("<!doctype html>"))).toBe(own);
  expect(
    await origin(() =>
      Response.json({ version: 1, origin: "https://feeds.test" }, { status: 404 }),
    ),
  ).toBe(own);
});

it("doesn't settle on an address it couldn't read", async () => {
  expect(await origin(() => new Response(null, { status: 503 }))).toBeNull();
  expect(await origin(() => Promise.reject(new Error("offline")))).toBeNull();
});
