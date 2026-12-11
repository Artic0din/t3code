import { expect, it, vi } from "vite-plus/test";

import { loadPulseReport } from "./pulseFeed";

const origin = "https://feeds.test";
const signal = new AbortController().signal;

it("reads the report from the feed's own address, up to 1 MiB", async () => {
  const report = { version: 1, services: [{ name: "Files", healthy: true }] };
  const json = JSON.stringify(report);
  const fetch = vi.spyOn(globalThis, "fetch");
  const answer = (response: Response) => fetch.mockResolvedValueOnce(response);
  try {
    for (const path of ["//elsewhere.test/pulse", "https://elsewhere.test/pulse"]) {
      expect(await loadPulseReport(path, origin, signal)).toBeNull();
    }
    expect(fetch).not.toHaveBeenCalled();
    answer(new Response(json));
    expect(await loadPulseReport("/pulse", origin, signal)).toEqual(report);
    answer(new Response(json + " ".repeat(1024 * 1024)));
    expect(await loadPulseReport("/pulse", origin, signal)).toBeNull();
    answer(new Response(json, { status: 503 }));
    expect(await loadPulseReport("/pulse", origin, signal)).toBeNull();
  } finally {
    fetch.mockRestore();
  }
});
