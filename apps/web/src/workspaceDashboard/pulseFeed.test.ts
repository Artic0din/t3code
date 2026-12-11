import { expect, it, vi } from "vite-plus/test";

import { loadPulseReport, readPulseReport } from "./pulseFeed";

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

const reportTime = "2026-12-10T22:00:00.000Z";
const gateway = {
  fingerprint: "1a2b3c4d",
  machine: "Fixture",
  route: "default",
  requests: 4,
  cap: 10,
  errors: 0,
};
const slot = { id: "one", title: "Test run", device: "Phone", state: "queued" };
const report = { version: 1, gateway: [gateway], ledger: [slot] };

it("preserves optional freshness, disconnected sections, and request counts", () => {
  const withMetadata = {
    ...report,
    updatedAt: reportTime,
    notConnected: ["wallets"],
    gateway: [{ ...gateway, models: [{ model: "example", requests: 4 }] }],
    ledger: [{ ...slot, updatedAt: reportTime }],
  };
  expect(readPulseReport(withMetadata)).toEqual(withMetadata);
});

it("keeps usable reports when optional metadata is missing or malformed", () => {
  expect(readPulseReport(report)).toStrictEqual(report);
  expect(
    readPulseReport({
      ...report,
      updatedAt: "invalid",
      notConnected: "wallets",
      gateway: [{ ...gateway, models: [{ model: "example", requests: -4 }] }],
      ledger: [{ ...slot, updatedAt: 123 }],
    }),
  ).toStrictEqual(report);
});
