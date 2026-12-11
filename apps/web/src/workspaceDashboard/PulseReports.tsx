/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import styles from "./pulse.module.css";
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon, SmartphoneIcon } from "lucide-react";
import { useState } from "react";

import { useFormattingLocale } from "../i18n/I18nProvider";
import { buildThreadRouteParams } from "../threadRoutes";
import type { PulseReport } from "./pulseFeed";

export function PhoneReport({ phone }: { phone: NonNullable<PulseReport["phone"]> }) {
  return (
    <div className={styles["pulse-phone"]}>
      <SmartphoneIcon aria-hidden className={styles["pulse-phone-symbol"]} />
      <div>
        <div className={styles["pulse-phone-heading"]}>
          <strong>{phone.name}</strong>
          <small>{phone.system}</small>
          <small>{phone.locked ? "Locked" : "Unlocked"}</small>
        </div>
        <div className={styles["pulse-phone-meta"]}>
          {phone.currentApp && <span>On screen · {phone.currentApp}</span>}
          <span>{phone.batteryPercent}%</span>
          {phone.lastRun && <span>{phone.lastRun}</span>}
        </div>
      </div>
    </div>
  );
}

export function LedgerReport({ slots }: { slots: NonNullable<PulseReport["ledger"]> }) {
  const rows = (recent: boolean) =>
    slots
      .filter((slot) => (slot.state === "recent") === recent)
      .map((slot) => (
        <div className={styles["pulse-row"]} key={slot.id}>
          <SmartphoneIcon />
          <div className={styles["pulse-row-title"]}>
            {slot.title}
            <small>{slot.device}</small>
          </div>
          <small className={styles["pulse-state"]} data-state={slot.state}>
            {slot.state === "active" ? "Active" : slot.state === "queued" ? "Queued" : "Recent"}
          </small>
          {slot.owner && (
            <Link
              className={styles["pulse-holder"]}
              to="/$environmentId/$threadId"
              params={buildThreadRouteParams(slot.owner)}
            >
              Open
            </Link>
          )}
        </div>
      ));
  const recent = rows(true);
  return (
    <>
      <h3>Device ledger</h3>
      {rows(false)}
      {recent.length > 0 && (
        <details>
          <summary>Recent · {recent.length}</summary>
          {recent}
        </details>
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
  const active = sites.filter((site) => site.visitors > 0);
  const quiet = sites.filter((site) => site.visitors === 0);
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
          <strong>{totals.today.toLocaleString(locale)}</strong>
        </div>
        <div>
          <small>Active sites</small>
          <strong>
            {active.length} / {sites.length}
          </strong>
        </div>
      </div>
      {active.map((site) => {
        const peak = Math.max(1, ...site.days);
        const points = site.days.map((n, day) => `${day * 12},${22 - (20 * n) / peak}`).join(" ");
        return (
          <div key={site.domain} className={styles["pulse-row"]}>
            <b className={styles["pulse-monogram"]}>{site.domain.slice(0, 1).toUpperCase()}</b>
            <strong>{site.domain}</strong>
            <svg
              className={styles["pulse-spark"]}
              viewBox="0 0 72 24"
              role="img"
              aria-label={site.days.join(", ")}
            >
              <polygon points={`0,24 ${points} 72,24`} fill="currentColor" opacity=".10" />
              <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" />
            </svg>
            <span>{site.visitors.toLocaleString(locale)} visitors</span>
          </div>
        );
      })}
      {quiet.length > 0 && (
        <details>
          <summary>Zero visits in 7 days · {quiet.length}</summary>
          {quiet.map((site) => (
            <div key={site.domain} className={styles["pulse-row"]}>
              {site.domain}
            </div>
          ))}
        </details>
      )}
    </>
  );
}

export function WalletReport({
  wallets,
  subscriptions,
}: Pick<PulseReport, "wallets" | "subscriptions">) {
  return (
    <>
      {wallets?.map((wallet) => (
        <div className={styles["pulse-row"]} key={wallet.name}>
          <div className={styles["pulse-row-title"]}>
            <strong>{wallet.name}</strong>
            <small>{wallet.description}</small>
          </div>
          <small className={wallet.low ? styles["pulse-warning"] : undefined}>
            {wallet.low ? "Low" : "Active"}
          </small>
          {wallet.billingUrl && (
            <a
              className={styles["pulse-holder"]}
              href={wallet.billingUrl}
              target="_blank"
              rel="noreferrer"
            >
              Open billing
              <ArrowUpRightIcon />
            </a>
          )}
        </div>
      ))}
      {wallets === undefined && <p className={styles["pulse-empty"]}>Credit balances offline</p>}
      {wallets?.length === 0 && <p className={styles["pulse-empty"]}>No credit balances</p>}
      <details>
        <summary>
          Subscriptions &amp; billing pages
          {subscriptions && ` · ${subscriptions.length}`}
        </summary>
        {subscriptions?.map((sub) => (
          <div className={styles["pulse-row"]} key={sub.name}>
            <div className={styles["pulse-row-title"]}>
              <strong>{sub.name}</strong>
              <small>{sub.description}</small>
            </div>
            {sub.billingUrl && (
              <a href={sub.billingUrl} target="_blank" rel="noreferrer">
                Plan
              </a>
            )}
          </div>
        ))}
        {subscriptions === undefined && <p className={styles["pulse-empty"]}>Offline</p>}
      </details>
    </>
  );
}

export function GatewayReport({ rows }: { rows: NonNullable<PulseReport["gateway"]> }) {
  const [selected, setSelected] = useState("");
  const items = [
    ...new Set(
      rows.flatMap((row) => [
        JSON.stringify(["key", row.fingerprint]),
        JSON.stringify(["machine", row.machine]),
        JSON.stringify(["route", row.route]),
      ]),
    ),
  ];
  const filtered = rows.filter(
    (row) =>
      !selected ||
      [
        JSON.stringify(["key", row.fingerprint]),
        JSON.stringify(["machine", row.machine]),
        JSON.stringify(["route", row.route]),
      ].includes(selected),
  );
  const keys = new Set(filtered.map((row) => row.fingerprint));
  return (
    <>
      <div className={styles["pulse-row"]}>
        <strong>Daily gateway limits</strong>
        <select
          aria-label="Filter gateway"
          value={selected}
          onChange={(event) => setSelected(event.target.value)}
        >
          <option value="">All keys, machines and routes</option>
          {items.map((id) => (
            <option value={id} key={id}>
              {JSON.parse(id)[1]}
            </option>
          ))}
        </select>
      </div>
      {[...keys].map((fingerprint) => (
        <details key={fingerprint}>
          <summary>{fingerprint}</summary>
          {filtered
            .filter((row) => row.fingerprint === fingerprint)
            .map((row) => (
              <div key={JSON.stringify([row.machine, row.route])} className={styles["pulse-row"]}>
                <div className={styles["pulse-row-title"]}>
                  {row.machine}
                  <small>{row.route}</small>
                </div>
                <span>
                  {row.requests} / {row.cap}
                </span>
                <small>{row.errors} errors</small>
              </div>
            ))}
        </details>
      ))}
    </>
  );
}
