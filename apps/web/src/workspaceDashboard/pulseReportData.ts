import type { PulseReport } from "./pulseFeed";

export type PulseSection = Exclude<keyof PulseReport, "version" | "updatedAt" | "notConnected">;
export type PulseSlot = NonNullable<PulseReport["ledger"]>[number] & {
  readonly updatedAt?: string | undefined;
};
export type PulseGatewayRow = NonNullable<PulseReport["gateway"]>[number] & {
  readonly models?:
    | ReadonlyArray<{ readonly model: string; readonly requests: number }>
    | undefined;
};
export type PulseReportData = Omit<
  PulseReport,
  "ledger" | "gateway" | "updatedAt" | "notConnected"
> & {
  readonly updatedAt?: string | undefined;
  readonly notConnected?: ReadonlyArray<PulseSection> | undefined;
  readonly ledger?: ReadonlyArray<PulseSlot> | undefined;
  readonly gateway?: ReadonlyArray<PulseGatewayRow> | undefined;
};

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
