import type { DeviceServiceState, DeviceSession } from "@t3tools/contracts";

export function pulseDeviceHosts(
  state: Pick<DeviceServiceState, "hosts" | "devices" | "sessions">,
) {
  return state.hosts.map((host) => {
    const inventory = state.devices.filter((device) => device.hostId === host.id);
    const claims = state.sessions.filter((session) => session.hostId === host.id);
    const inventoryMatch = (session: DeviceSession, id: string | undefined) =>
      inventory.find((device) => device.platform === session.platform && device.id === id);
    const assignments = claims.map((session) => ({
      session,
      exact: inventoryMatch(session, session.deviceId),
      alias: inventoryMatch(session, session.openedAs),
    }));
    const aliasSerials = new Map<(typeof inventory)[number], Set<string>>();
    for (const { session, exact, alias } of assignments) {
      if (exact || !alias) continue;
      const serials = aliasSerials.get(alias) ?? new Set<string>();
      serials.add(session.deviceId);
      aliasSerials.set(alias, serials);
    }
    const holders = new Map<(typeof inventory)[number], DeviceSession[]>();
    const missing: DeviceSession[] = [];
    for (const { session, exact, alias } of assignments) {
      if ((exact ?? alias)?.physical) continue;
      const match = exact ?? (alias && aliasSerials.get(alias)?.size === 1 ? alias : undefined);
      if (!match) {
        missing.push(session);
        continue;
      }
      const group = holders.get(match) ?? [];
      group.push(session);
      holders.set(match, group);
    }
    const devices = inventory
      .filter((device) => !device.physical)
      .map((device) => ({ device, holders: holders.get(device) ?? [] }));
    return { host, devices, missing };
  });
}
