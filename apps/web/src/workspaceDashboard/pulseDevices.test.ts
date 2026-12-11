import {
  ThreadId,
  type DeviceHostSummary,
  type DeviceSession,
  type DeviceSummary,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { pulseDeviceHosts } from "./pulseDevices";

function host(id: string): DeviceHostSummary {
  return {
    id,
    kind: "local",
    label: id,
    platforms: [],
    hubInstalled: true,
    agentDeviceInstalled: true,
  };
}
function device(hostId: string, id: string): DeviceSummary {
  return {
    id,
    hostId,
    name: id,
    booted: true,
    version: "16",
    physical: false,
    platform: "android",
  };
}
function session(
  hostId: string,
  deviceId: string,
  thread: string,
  openedAs?: string,
): DeviceSession {
  return {
    hostId,
    deviceId,
    threadId: ThreadId.make(thread),
    platform: "android",
    openedAt: "2026-12-10T01:00:00Z",
    ...(openedAs === undefined ? {} : { openedAs }),
  };
}

it("U4: keeps same-named devices on separate hosts and prefers the assigned id after a boot", () => {
  const owner = session("one", "instance", "first", "pool");
  const temporary = session("two", "not-yet-in-inventory", "second", "pool");
  const missing = session("one", "gone", "third");
  const result = pulseDeviceHosts({
    hosts: [host("one"), host("two")],
    devices: [device("one", "pool"), device("one", "instance"), device("two", "pool")],
    sessions: [owner, temporary, missing],
  });
  expect(result.map((entry) => entry.devices.map((row) => row.holders))).toEqual([
    [[], [owner]],
    [[temporary]],
  ]);
  expect(result.map((entry) => entry.missing)).toEqual([[missing], []]);
});

it("U4: keeps distinct booted serials visible and excludes a physical phone and its claims", () => {
  const a = session("one", "emulator-5554", "a", "pool");
  const b = session("one", "emulator-5556", "b", "pool");
  const phone = { ...device("one", "pixel"), physical: true };
  const result = pulseDeviceHosts({
    hosts: [host("one")],
    devices: [device("one", "pool"), phone],
    sessions: [a, b, session("one", "pixel", "phone"), session("one", "pixel-usb", "usb", "pixel")],
  });
  expect(result[0]?.devices.map((row) => [row.device.id, row.holders])).toEqual([["pool", []]]);
  expect(result[0]?.missing).toEqual([a, b]);
});
