/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import styles from "./pulse.module.css";
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon, BatteryMediumIcon, WalletIcon } from "lucide-react";
import { useId, useState } from "react";

import { useNowMinute } from "../hooks/useNowMinute";
import { useFormattingLocale } from "../i18n/I18nProvider";
import { buildThreadRouteParams } from "../threadRoutes";
import type { PulseReport } from "./pulseFeed";
import { PulseDisclosure } from "./PulseDisclosure";
import { pulseAge, type PulseGatewayRow, type PulseSlot } from "./pulseReportData";

export function PhoneReport({ phone }: { phone: NonNullable<PulseReport["phone"]> }) {
  return (
    <div className={styles["pulse-phone"]}>
      <span aria-hidden className={styles["pulse-picture"]} />
      <div>
        <div className={styles["pulse-phone-heading"]}>
          <strong>{phone.name}</strong>
          <small className={[styles["pulse-chip"], styles["pulse-mono"]].join(" ")}>
            {phone.system}
          </small>
          <small className={styles["pulse-state"]} data-state={phone.locked ? undefined : "good"}>
            {phone.locked ? "Locked" : "Unlocked"}
          </small>
        </div>
        <div className={styles["pulse-phone-meta"]}>
          {phone.currentApp && (
            <span>
              On screen: <strong>{phone.currentApp}</strong>
            </span>
          )}
          <span>
            <BatteryMediumIcon aria-hidden />
            {phone.batteryPercent}%
          </span>
          {phone.lastRun && (
            <span>
              Last run: <small className={styles["pulse-mono"]}>{phone.lastRun}</small>
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

export function LedgerReport({ slots }: { slots: ReadonlyArray<PulseSlot> }) {
  const now = useNowMinute() + ":00.000Z";
  const rows = (recent: boolean) =>
    slots
      .filter((slot) => (slot.state === "recent") === recent)
      .map((slot) => {
        const age = slot.updatedAt ? pulseAge(slot.updatedAt, now) : null;
        return (
          <div className={styles["pulse-row"]} key={slot.id}>
            <span aria-hidden className={styles["pulse-picture"]} />
            <div className={styles["pulse-row-title"]}>
              {slot.title}
              <small>
                {slot.device}
                {age && (
                  <>
                    {" · "}
                    <time dateTime={slot.updatedAt}>{age}</time>
                  </>
                )}
              </small>
            </div>
            <small className={styles["pulse-state"]} data-state={slot.state}>
              {slot.state === "active" ? "Active" : slot.state === "queued" ? "Queued" : "Recent"}
            </small>
            {slot.owner ? (
              <Link
                className={styles["pulse-holder"]}
                to="/$environmentId/$threadId"
                params={buildThreadRouteParams(slot.owner)}
                aria-label={`Open ${slot.title}`}
              >
                Open
              </Link>
            ) : null}
          </div>
        );
      });
  const recent = rows(true);
  return (
    <>
      <h3>Device ledger</h3>
      {rows(false)}
      {recent.length > 0 && (
        <PulseDisclosure title="Recent" detail={recent.length}>
          {recent}
        </PulseDisclosure>
      )}
      {slots.length === 0 && <p className={styles["pulse-empty"]}>No test slots</p>}
    </>
  );
}

export function AnalyticsReport({ sites }: { sites: NonNullable<PulseReport["sites"]> }) {
  const locale = useFormattingLocale();
  const totals = sites.reduce(
    (sum, site) => ({
      visitors: sum.visitors + site.visitors,
      pageviews: sum.pageviews + site.pageviews,
      today: sum.today + site.today,
    }),
    { visitors: 0, pageviews: 0, today: 0 },
  );
  const isActive = (site: (typeof sites)[number]) =>
    site.visitors > 0 || site.pageviews > 0 || site.today > 0 || site.days.some((day) => day > 0);
  const active = sites.filter(isActive);
  const quiet = sites.filter((site) => !isActive(site));
  return (
    <>
      <div className={styles["pulse-figures"]}>
        <div>
          <small>Visitors (7d)</small>
          <strong>{totals.visitors.toLocaleString(locale)}</strong>
        </div>
        <div>
          <small>Pageviews (7d)</small>
          <strong>{totals.pageviews.toLocaleString(locale)}</strong>
        </div>
        <div>
          <small>Today (24h)</small>
          <strong className={styles["pulse-good"]}>{totals.today.toLocaleString(locale)}</strong>
        </div>
        <div>
          <small>Active sites</small>
          <strong>
            {active.length}/{sites.length}
          </strong>
        </div>
      </div>
      {active.map((site) => {
        const peak = Math.max(1, ...site.days);
        const heights = site.days.map((n) => 21 - (18 * n) / peak);
        const points = heights.map((height, day) => `${day * 11.5 + 1},${height}`).join(" ");
        return (
          <div key={site.domain} className={styles["pulse-row"]}>
            <b aria-hidden className={styles["pulse-monogram"]}>
              {site.domain.slice(0, 1).toUpperCase()}
            </b>
            <div className={styles["pulse-row-title"]}>
              <strong>{site.domain}</strong>
            </div>
            <svg
              className={styles["pulse-spark"]}
              viewBox="0 0 72 24"
              role="img"
              aria-label={site.days.join(", ")}
            >
              <polygon points={`1,24 ${points} 70,24`} fill="currentColor" opacity=".10" />
              <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" />
              <circle cx="70" cy={heights.at(-1)} r="2" fill="currentColor" />
            </svg>
            <span className={[styles["pulse-visits"], styles["pulse-mono"]].join(" ")}>
              <strong>{site.visitors.toLocaleString(locale)} visitors</strong>
              <small className={styles["pulse-mono"]}>
                {site.pageviews.toLocaleString(locale)} views
                {site.today > 0 ? ` · +${site.today.toLocaleString(locale)} today` : null}
              </small>
            </span>
          </div>
        );
      })}
      {quiet.length > 0 && (
        <PulseDisclosure
          title="Zero visits in 7 days"
          detail={`${quiet.length} ${quiet.length === 1 ? "site" : "sites"}`}
        >
          {quiet.map((site) => (
            <div key={site.domain} className={styles["pulse-row"]}>
              {site.domain}
            </div>
          ))}
        </PulseDisclosure>
      )}
    </>
  );
}

export function WalletReport({
  wallets,
  subscriptions,
  walletsStatus = "Not connected",
  subscriptionsStatus = "Not connected",
}: Pick<PulseReport, "wallets" | "subscriptions"> & {
  walletsStatus?: string;
  subscriptionsStatus?: string;
}) {
  return (
    <>
      {wallets?.map((wallet) => (
        <div className={[styles["pulse-row"], styles["pulse-wallet"]].join(" ")} key={wallet.name}>
          <WalletIcon aria-hidden />
          <div className={styles["pulse-row-title"]}>
            <strong>{wallet.name}</strong>
            <small>{wallet.description}</small>
          </div>
          <small
            className={[styles["pulse-state"], styles["pulse-mono"]].join(" ")}
            data-state={wallet.low ? "active" : "good"}
          >
            {wallet.low ? "Low" : "Active"}
          </small>
          {wallet.billingUrl && (
            <a
              className={[
                styles["pulse-holder"],
                wallet.low ? styles["pulse-primary"] : undefined,
              ].join(" ")}
              href={wallet.billingUrl}
              target="_blank"
              rel="noreferrer"
            >
              {wallet.low ? "Top up" : "Open billing"}
              <ArrowUpRightIcon />
            </a>
          )}
        </div>
      ))}
      {wallets === undefined && (
        <div className={styles["pulse-row"]}>
          <span>Credit balances</span>
          <small>{walletsStatus}</small>
        </div>
      )}
      {wallets?.length === 0 && <p className={styles["pulse-empty"]}>No credit balances</p>}
      {subscriptions === undefined ? (
        <div className={styles["pulse-row"]}>
          <span>Subscriptions</span>
          <small>{subscriptionsStatus}</small>
        </div>
      ) : (
        <PulseDisclosure title="Subscriptions & billing pages" detail={subscriptions.length}>
          <div className={styles["pulse-subscriptions"]}>
            {subscriptions.map((sub) => (
              <div className={styles["pulse-row"]} key={sub.name}>
                <WalletIcon aria-hidden />
                <div className={styles["pulse-row-title"]}>
                  <strong>{sub.name}</strong>
                  <small>{sub.description}</small>
                </div>
                {sub.billingUrl && (
                  <a
                    className={styles["pulse-mono"]}
                    href={sub.billingUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Plan
                    <ArrowUpRightIcon aria-hidden />
                  </a>
                )}
              </div>
            ))}
          </div>
          {subscriptions.length === 0 && <p className={styles["pulse-empty"]}>No subscriptions</p>}
        </PulseDisclosure>
      )}
    </>
  );
}

type GatewayFilter = "key" | "machine" | "route";

function gatewayFilterOptions(
  row: PulseGatewayRow,
): ReadonlyArray<readonly [GatewayFilter, string]> {
  return [
    ["key", row.fingerprint],
    ["machine", row.machine],
    ["route", row.route],
  ];
}

export function GatewayReport({ rows }: { rows: ReadonlyArray<PulseGatewayRow> }) {
  const modelsHeadingId = useId();
  const [selection, setSelection] = useState("");
  const filters = new Map(
    rows
      .flatMap(gatewayFilterOptions)
      .map(([kind, value]) => [JSON.stringify([kind, value]), { kind, value }]),
  );
  const selected = filters.get(selection);
  const filtered = rows.filter(
    (row) =>
      selected === undefined ||
      gatewayFilterOptions(row).some(
        ([kind, value]) => kind === selected.kind && value === selected.value,
      ),
  );
  const groups = new Map<string, PulseGatewayRow[]>();
  const routes = new Map<string, Map<string, number>>();
  for (const row of filtered) {
    const group = groups.get(row.fingerprint) ?? [];
    group.push(row);
    groups.set(row.fingerprint, group);
    const models = routes.get(row.route) ?? new Map<string, number>();
    for (const { model, requests } of row.models ?? [])
      models.set(model, (models.get(model) ?? 0) + requests);
    routes.set(row.route, models);
  }
  return (
    <>
      <div className={styles["pulse-row"]}>
        <strong>Daily gateway limits</strong>
        <select
          aria-label="Filter gateway"
          value={selected === undefined ? "" : selection}
          onChange={(event) => setSelection(event.target.value)}
        >
          <option value="">All keys, machines and routes</option>
          {(["key", "machine", "route"] as const).map((kind) => (
            <optgroup
              key={kind}
              label={kind === "key" ? "Keys" : kind === "machine" ? "Machines" : "Routes"}
            >
              {[...filters]
                .filter(([, filter]) => filter.kind === kind)
                .map(([id, filter]) => (
                  <option value={id} key={id}>
                    {filter.value}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
      </div>
      {rows.length === 0 && <p className={styles["pulse-empty"]}>No gateway activity</p>}
      {[...groups].map(([fingerprint, group]) => {
        const errors = group.reduce((total, row) => total + row.errors, 0);
        return (
          <PulseDisclosure
            key={fingerprint}
            title={fingerprint}
            detail={
              <span className={errors > 0 ? styles["pulse-warning"] : undefined}>
                {errors} {errors === 1 ? "error" : "errors"}
              </span>
            }
          >
            {group.map((row) => (
              <div key={JSON.stringify([row.machine, row.route])} className={styles["pulse-row"]}>
                <div className={styles["pulse-row-title"]}>
                  {row.machine}
                  <small>{row.route}</small>
                </div>
                <span
                  className={
                    row.cap > 0 && row.requests >= row.cap ? styles["pulse-warning"] : undefined
                  }
                >
                  {row.requests} / {row.cap}
                  <span className="sr-only"> requests</span>
                </span>
                <small>
                  {row.errors} {row.errors === 1 ? "error" : "errors"}
                </small>
              </div>
            ))}
          </PulseDisclosure>
        );
      })}
      {rows.length > 0 && (
        <section aria-labelledby={modelsHeadingId}>
          <h3 id={modelsHeadingId}>Top models by route</h3>
          {[...routes].map(([route, models]) => (
            <PulseDisclosure key={route} title={route} detail={models.size}>
              {models.size === 0 ? (
                <p className={styles["pulse-empty"]}>No models reported</p>
              ) : (
                <ol>
                  {[...models]
                    .toSorted(
                      (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
                    )
                    .map(([model, requests]) => (
                      <li className={styles["pulse-row"]} key={model}>
                        <span>{model}</span>
                        <small>{requests}</small>
                      </li>
                    ))}
                </ol>
              )}
            </PulseDisclosure>
          ))}
        </section>
      )}
    </>
  );
}
