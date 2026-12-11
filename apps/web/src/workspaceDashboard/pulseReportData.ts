import type { PulseReport } from "./pulseFeed";

export type PulseSlot = NonNullable<PulseReport["ledger"]>[number];
export type PulseGatewayRow = NonNullable<PulseReport["gateway"]>[number];

export function pulseAge(timestamp: string, now: string) {
  const elapsedMinutes = Math.floor((Date.parse(now) - Date.parse(timestamp)) / 60_000);
  if (!Number.isFinite(elapsedMinutes)) return null;
  if (elapsedMinutes < 1) return "just now";
  const elapsedHours = Math.floor(elapsedMinutes / 60);
  const elapsedDays = Math.floor(elapsedHours / 24);
  const formatter = new Intl.RelativeTimeFormat("en");
  if (elapsedDays > 0) return formatter.format(-elapsedDays, "day");
  if (elapsedHours > 0) return formatter.format(-elapsedHours, "hour");
  return formatter.format(-elapsedMinutes, "minute");
}
