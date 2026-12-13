import { useGT } from "gt-react";
import {
  enumerateDays,
  enumerateHourStarts,
  formatDayShort,
  formatTokens,
} from "@t3tools/shared/usageFormat";
import { breakdownHourLabel } from "../components/usage/usageBreakdown";
import { useClientSettings } from "../hooks/useSettings";
import { resolveHour12 } from "../timestampFormat";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { useId } from "react";
import { useFormattingLocale } from "../i18n/I18nProvider";
import type { UsageView } from "../state/usage";

export function PulseTrend({ shown }: { readonly shown: NonNullable<UsageView["shown"]> }) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const hour12 = useClientSettings((settings) => resolveHour12(settings.timestampFormat));
  const id = useId();
  const { window, merged } = shown;
  const hourly = window.resolution === "hour";
  const periods =
    hourly && window.sinceTime && window.untilTime
      ? enumerateHourStarts(window.sinceTime, window.untilTime)
      : enumerateDays(window.sinceDay, window.untilDay);
  const totals = hourly
    ? new Map(merged.hourly.map((row) => [row.hourStart, row.totalTokens]))
    : new Map(merged.daily.map((row) => [row.day, row.totalTokens]));
  if (periods.length < 2) return null;
  const points = periods.map((key, index) => ({
    key,
    x: (index * 100) / (periods.length - 1),
    value: totals.get(key) ?? 0,
    label: hourly
      ? breakdownHourLabel(key, periods, window.timeZone, hour12, locale)
      : formatDayShort(key, locale),
  }));
  const pointLabel = (p: (typeof points)[number]) =>
    gt`${{ period: p.label }} · ${{ count: p.value.toLocaleString(locale) }} tokens`;
  const peak = Math.max(...points.map((p) => p.value));
  if (peak <= 0) return null;
  const top = Math.ceil(peak / 2) * 2;
  const line = points.map(({ x, value }) => x + "," + (100 - (100 * value) / top)).join(" ");
  const count = points.length === 7 ? 7 : Math.min(5, points.length);
  const labels = Array.from(
    { length: count },
    (_, i) => points[Math.round((i * (points.length - 1)) / (count - 1))]!,
  );
  return (
    <div className="flex min-w-0 flex-1 gap-3 py-2 text-2xs text-muted-foreground tabular-nums">
      <div aria-hidden className="flex h-28 flex-col items-end justify-between leading-none">
        {[top, top / 2, 0].map((value) => (
          <span key={value}>{formatTokens(value, locale)}</span>
        ))}
      </div>
      <div className="@container min-w-0 flex-1">
        <div className="relative mx-5 mt-1.5 h-25 text-(--workspace-blue)">
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="size-full overflow-visible"
            role="img"
            aria-label={points.map(pointLabel).join(", ")}
          >
            <defs>
              <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
                <stop stopColor="currentColor" stopOpacity=".24" />
                <stop offset="1" stopColor="currentColor" stopOpacity=".02" />
              </linearGradient>
            </defs>
            <path
              d="M0 0H100 M0 50H100 M0 100H100"
              stroke="var(--pulse-rule)"
              vectorEffect="non-scaling-stroke"
            />
            <polygon points={"0,100 " + line + " 100,100"} fill={"url(#" + id + ")"} />
            <polyline
              points={line}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          {points.map((p) => (
            <SharedTooltipTrigger
              key={p.key}
              label={pointLabel(p)}
              render={
                <span
                  className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-current bg-card"
                  style={{ left: p.x + "%", top: 100 - (100 * p.value) / top + "%" }}
                />
              }
            />
          ))}
        </div>
        <div aria-hidden className="relative mx-5 mt-2.5 h-4 whitespace-nowrap">
          {labels.map((p, index) => (
            <span
              key={p.key}
              className={
                index === 0
                  ? "absolute"
                  : index === labels.length - 1
                    ? "absolute -translate-x-full"
                    : index === Math.floor(labels.length / 2)
                      ? "absolute -translate-x-1/2"
                      : "absolute hidden -translate-x-1/2 @min-[25rem]:inline"
              }
              style={{ left: p.x + "%" }}
            >
              {p.label}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
