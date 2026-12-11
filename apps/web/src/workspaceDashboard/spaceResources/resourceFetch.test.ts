import { expect, it, vi } from "vite-plus/test";

import { fileGroups } from "./model";
import { loadSpacePreview } from "./preview";
import { loadSpaceResources, spaceFeedUrl } from "./resourceFetch";
import {
  fixtureProject,
  fixtureResources,
  otherEnvironment,
  otherProject,
} from "./fixtures.test-support";

const origin = "https://example.test";

it("counts only the types present in the gallery and keeps pinned docs together", () => {
  const { pinned, filters } = fileGroups(fixtureResources.files);
  expect(pinned.map(({ name }) => name)).toEqual(["Release handoff.md"]);
  expect(filters).toEqual([
    { value: "all", count: 4 },
    { value: "pictures", count: 1 },
    { value: "docs", count: 1 },
    { value: "html", count: 1 },
    { value: "tables", count: 1 },
  ]);
});

it("scopes the feed URL to both IDs and rejects non-local configuration", () => {
  const url = spaceFeedUrl("/space-feed?format=v1&projectId=wrong", origin, fixtureProject);
  expect(url).toBe(
    "https://example.test/space-feed?format=v1&projectId=release&environmentId=studio",
  );
  expect(spaceFeedUrl("/space-feed", origin, fixtureProject, "github.com/example/one")).toBe(
    "https://example.test/space-feed?environmentId=studio&projectId=release&repository=github.com%2Fexample%2Fone",
  );
  for (const path of [
    "//elsewhere.test/feed",
    "/\\elsewhere.test/feed",
    "https://elsewhere.test/feed",
    "javascript:void(0)",
  ]) {
    expect(spaceFeedUrl(path, origin, fixtureProject)).toBeNull();
  }
});

it("accepts an empty scoped feed and hides data from a different project or environment", async () => {
  const empty = { project: fixtureProject, files: [], meetings: [] };
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(empty));
  const signal = new AbortController().signal;
  try {
    const url = `${origin}/space-feed`;
    await expect(loadSpaceResources(url, fixtureProject, signal)).resolves.toEqual(empty);
    await expect(loadSpaceResources(url, otherEnvironment, signal)).resolves.toBeNull();
    await expect(loadSpaceResources(url, otherProject, signal)).resolves.toBeNull();
    expect(fetch).toHaveBeenCalledWith(
      url,
      expect.objectContaining({ mode: "cors", redirect: "error" }),
    );
  } finally {
    fetch.mockRestore();
  }
});

it("treats failed, malformed, or oversized responses as unavailable", async () => {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValueOnce(new TypeError("Network unavailable"))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      new Response("<html>Sign in</html>", { headers: { "content-type": "text/html" } }),
    )
    .mockResolvedValueOnce(new Response("{", { headers: { "content-type": "application/json" } }))
    .mockResolvedValueOnce(Response.json({ ...fixtureResources, files: [{ id: "missing-name" }] }))
    .mockResolvedValueOnce(
      Response.json({ ...fixtureResources, files: Array(2).fill(fixtureResources.files[0]) }),
    )
    .mockResolvedValueOnce(
      new Response(" ".repeat(1_048_577), { headers: { "content-type": "application/json" } }),
    );
  const signal = new AbortController().signal;
  try {
    for (let i = 0; i < 7; i++) {
      await expect(
        loadSpaceResources(`${origin}/space-feed`, fixtureProject, signal),
      ).resolves.toBeNull();
    }
  } finally {
    fetch.mockRestore();
  }
});

it("bounds media reads, checks the received type, and skips cross-origin paths", async () => {
  const preview = { type: "path", path: "/space-files/release.pdf" } as const;
  const file = { id: "release", name: "release.pdf", preview };
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementationOnce(
      async () => new Response("%PDF-1.7", { headers: { "content-type": "application/pdf" } }),
    )
    .mockImplementationOnce(
      async () =>
        new Response("<html>Sign in</html>", { headers: { "content-type": "text/html" } }),
    )
    .mockImplementationOnce(
      async () => new Response(" ".repeat(131_073), { headers: { "content-type": "text/html" } }),
    );
  const signal = new AbortController().signal;
  try {
    const pdf = await loadSpacePreview(file, origin, signal);
    expect(pdf).toMatchObject({ kind: "pdf", blob: { type: "application/pdf", size: 8 } });
    await expect(loadSpacePreview(file, origin, signal)).resolves.toBeNull();
    await expect(
      loadSpacePreview({ ...file, name: "release.html" }, origin, signal),
    ).resolves.toBeNull();
    await expect(
      loadSpacePreview(
        { ...file, preview: { ...preview, path: "//other.test/release.pdf" } },
        origin,
        signal,
      ),
    ).resolves.toBeNull();
    expect(fetch).toHaveBeenCalledTimes(3);
  } finally {
    fetch.mockRestore();
  }
});
