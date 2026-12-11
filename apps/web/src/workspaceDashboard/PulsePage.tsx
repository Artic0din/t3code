/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import styles from "./pulse.module.css";
import type { DeviceSession, EnvironmentId, UsageSummary } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { formatPercent, formatTokens, formatUsd, makeWindow } from "@t3tools/shared/usageFormat";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import {
  ActivityIcon,
  ArrowUpRightIcon,
  LaptopIcon,
  RefreshCwIcon,
  SmartphoneIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { AsyncResult, Atom } from "effect/reactivity";

import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { Button } from "../components/ui/button";
import { SidebarInset } from "../components/ui/sidebar";
import { isElectron } from "../env";
import { useFormattingLocale } from "../i18n/I18nProvider";
import { useNowMinute } from "../hooks/useNowMinute";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  deviceEnvironment,
  deviceHostProbeAtom,
  NO_DEVICE_PROBE_ATOM,
  useDeviceState,
} from "../state/device";
import { useEnvironmentProviders, useEnvironments } from "../state/environments";
import { useThreadShell } from "../state/entities";
import { useUsage, type UsageView } from "../state/usage";
import { buildThreadRouteParams } from "../threadRoutes";
import { isModelCostUnknown, type ModelTotals } from "@t3tools/shared/usageMerge";
import {
  AnalyticsReport,
  GatewayReport,
  LedgerReport,
  PhoneReport,
  WalletReport,
} from "./PulseReports";
import { usePulseReport } from "./pulseFeed";
import { PulseDisclosure } from "./PulseDisclosure";
import { pulseUsageGroups } from "./pulseUsage";
import { PulseShipping, usePulseShipping } from "./PulseShipping";
import { pulseAge, type PulseReportData, type PulseSection } from "./pulseReportData";
import { pulseDeviceHosts } from "./pulseDevices";

const pulsePath = import.meta.env.VITE_WORKSPACE_PULSE_PATH;
const tabs = [
  ["all", "All"],
  ["machines", "Machines"],
  ["devices", "Devices"],
  ["usage", "Usage"],
  ["wallets", "Wallets"],
  ["analytics", "Analytics"],
  ["shipping", "Shipping"],
] as const;
type PulseTab = (typeof tabs)[number][0];

const deviceCount = Atom.family((key: string) =>
  Atom.make((get) => {
    let count: number | undefined;
    for (const environmentId of JSON.parse(key) as ReadonlyArray<EnvironmentId>) {
      const state = AsyncResult.getOrElse(
        get(deviceEnvironment.state({ environmentId, input: {} })),
        () => null,
      );
      if (state === null || state.hostStatus === "disabled") continue;
      const hosts = pulseDeviceHosts(state);
      count =
        (count ?? 0) +
        hosts.reduce((total, host) => total + host.devices.length + host.missing.length, 0);
    }
    return count;
  }),
);

function Panel({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className={styles["pulse-panel"]}>
      <h2>{title}</h2>
      <div className={styles["pulse-surface"]}>{children}</div>
    </section>
  );
}

function FeedStatus({ title, status }: { title: ReactNode; status: string }) {
  return (
    <div className={styles["pulse-row"]}>
      <span>{title}</span>
      <small>{status}</small>
    </div>
  );
}

function SessionLink({
  environmentId,
  session,
}: {
  environmentId: EnvironmentId;
  session: DeviceSession;
}) {
  const ref = scopeThreadRef(environmentId, session.threadId);
  const shell = useThreadShell(ref);
  return (
    <Link
      className={styles["pulse-holder"]}
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(ref)}
    >
      {shell?.title || "Open thread"}
      <ArrowUpRightIcon />
    </Link>
  );
}

function EnvironmentDevices({
  environmentId,
  label,
}: {
  environmentId: EnvironmentId;
  label: string;
}) {
  const { state, loaded, error } = useDeviceState(environmentId);
  // The server lists no devices until something asks it to look for them.
  useAtomMount(
    loaded && state.hostStatus !== "disabled"
      ? deviceHostProbeAtom(environmentId)
      : NO_DEVICE_PROBE_ATOM,
  );
  if (error)
    return (
      <div className={styles["pulse-row"]}>
        <span>{label}</span>
        <small>{error}</small>
      </div>
    );
  if (!loaded)
    return (
      <div className={styles["pulse-row"]}>
        <span>{label}</span>
        <small>Loading devices…</small>
      </div>
    );
  const hosts = pulseDeviceHosts(state);
  if (!hosts.length)
    return (
      <div className={styles["pulse-row"]}>
        <span>{label}</span>
        <small>Not connected</small>
      </div>
    );
  return hosts.map(({ host, devices, missing }) => (
    <div key={host.id} className={styles["pulse-host"]}>
      <div className={styles["pulse-host-heading"]}>
        <strong>{host.kind === "local" ? label : host.label}</strong>
        {host.kind !== "local" && <small>{label}</small>}
      </div>
      {devices.map(({ device, holders }) => (
        <div className={styles["pulse-row"]} key={JSON.stringify([device.platform, device.id])}>
          <SmartphoneIcon aria-hidden />
          <div className={styles["pulse-row-title"]}>
            {device.name}
            <small>
              {device.platform} · {device.version}
            </small>
          </div>
          <div className={styles["pulse-claims"]}>
            {holders.length ? (
              holders.map((session) => (
                <SessionLink
                  key={session.threadId}
                  environmentId={environmentId}
                  session={session}
                />
              ))
            ) : (
              <small>{device.booted ? "Free" : "Shut down"}</small>
            )}
          </div>
        </div>
      ))}
      {missing.map((session) => (
        <div
          className={styles["pulse-row"]}
          key={JSON.stringify([session.deviceId, session.threadId])}
        >
          <span>{session.deviceId}</span>
          <small>Outside current inventory</small>
          <SessionLink environmentId={environmentId} session={session} />
        </div>
      ))}
      {!devices.length && !missing.length && (
        <p className={styles["pulse-empty"]}>
          {state.hostStatuses[host.id]?.detail || "No devices reported"}
        </p>
      )}
    </div>
  ));
}

function hasUsageSource(summary: UsageSummary | null) {
  return (
    summary !== null &&
    (summary.buckets.length > 0 ||
      summary.sources.some((source) => source.status === "ok" || source.status === "partial"))
  );
}

function UsageModels({
  models,
  spend,
  locale,
  showProvider,
}: {
  models: ReadonlyArray<ModelTotals>;
  spend: number;
  locale: string | undefined;
  showProvider?: boolean;
}) {
  return models.map((model) => {
    const unpriced = isModelCostUnknown(model);
    return (
      <div key={JSON.stringify([model.provider, model.model])} className={styles["pulse-row"]}>
        <div className={styles["pulse-row-title"]}>
          <span>{model.model}</span>
          {showProvider ? <small>{model.provider}</small> : null}
        </div>
        <span>{formatTokens(model.totalTokens, locale)}</span>
        <span>{unpriced ? "Unpriced" : formatUsd(model.costUsd, locale)}</span>
        <small>
          {unpriced ? null : formatPercent(spend === 0 ? 0 : model.costUsd / spend, 1, locale)}
        </small>
      </div>
    );
  });
}

function UsagePanel({
  report,
  status,
  usage,
  days,
  setDays,
  machineId,
  setMachineId,
  environments,
}: {
  report: PulseReportData["gateway"];
  status: string;
  usage: UsageView;
  days: number;
  setDays: (days: number) => void;
  machineId: EnvironmentId | null;
  setMachineId: (machineId: EnvironmentId | null) => void;
  environments: ReturnType<typeof useEnvironments>["environments"];
}) {
  const locale = useFormattingLocale();
  const providers = useEnvironmentProviders();
  const nativeGroups =
    report?.some((row) => row.models !== undefined) || usage.isPending || usage.isPartial
      ? []
      : pulseUsageGroups(usage.selectedEnvironments, providers);
  const answered = usage.selectedEnvironments.some((env) => hasUsageSource(env.summary));
  const failures = usage.selectedEnvironments.filter((env) => env.error !== null);
  const unpricedShare = formatPercent(usage.merged.costQuality.unpricedShare, undefined, locale);
  const allUnpriced =
    usage.merged.models.length > 0 && usage.merged.models.every(isModelCostUnknown);
  return (
    <Panel title="Model gateway">
      <div className={styles["pulse-row"]}>
        <strong>Model usage</strong>
        <select
          aria-label="Machine"
          value={machineId ?? ""}
          onChange={(event) =>
            setMachineId(
              environments.find((env) => env.environmentId === event.target.value)?.environmentId ??
                null,
            )
          }
        >
          <option value="">All machines</option>
          {environments.map((env) => (
            <option key={env.environmentId} value={env.environmentId}>
              {env.label}
            </option>
          ))}
        </select>
        <select
          aria-label="Date range"
          value={days}
          onChange={(event) => setDays(Number(event.target.value))}
        >
          <option value={1}>24 hours</option>
          <option value={7}>7 days</option>
          <option value={30}>30 days</option>
        </select>
      </div>
      {failures.map((env) => (
        <p role="status" key={env.environmentId} className={styles["pulse-empty"]}>
          {env.label} · {env.error}
        </p>
      ))}
      {usage.isPartial || usage.isPending ? (
        <p role="status" className={styles["pulse-empty"]}>
          Loading usage…
        </p>
      ) : answered ? (
        <>
          <div className={styles["pulse-figures"]}>
            <div>
              <small>Spend</small>
              <strong>{allUnpriced ? "Unpriced" : formatUsd(usage.merged.costUsd, locale)}</strong>
            </div>
            <div>
              <small>Tokens</small>
              <strong>{formatTokens(usage.merged.totalTokens, locale)}</strong>
            </div>
          </div>
          {!allUnpriced && usage.merged.costQuality.unpricedShare > 0 ? (
            <p className={styles["pulse-empty"]}>
              API estimate excludes {unpricedShare} unpriced records.
            </p>
          ) : null}
          {nativeGroups.length === 0 ? (
            <UsageModels
              models={usage.merged.models}
              spend={usage.merged.costUsd}
              locale={locale}
              showProvider
            />
          ) : (
            <>
              <h3>Top models</h3>
              {nativeGroups.map(({ key, title, environment, models }) => (
                <PulseDisclosure key={key} title={title} detail={environment}>
                  <UsageModels models={models} spend={usage.merged.costUsd} locale={locale} />
                </PulseDisclosure>
              ))}
            </>
          )}
        </>
      ) : failures.length === 0 ? (
        <p className={styles["pulse-empty"]}>Not connected</p>
      ) : null}
      {report ? (
        <GatewayReport rows={report} />
      ) : (
        <FeedStatus status={status} title="Gateway caps and errors" />
      )}
      <Link to="/usage" className={[styles["pulse-row"], styles["pulse-link"]].join(" ")}>
        Open usage
        <ArrowUpRightIcon />
      </Link>
    </Panel>
  );
}

function usageWindow(days: number) {
  return makeWindow(days, undefined, days === 1 ? "hour" : "day");
}

export function PulsePage() {
  const formattingLocale = useFormattingLocale();
  const now = useNowMinute() + ":00.000Z";
  const { environments } = useEnvironments();
  const feed = usePulseReport(pulsePath);
  const report: PulseReportData | null = feed.report;
  const [receipt, setReceipt] = useState(() => ({ report, at: report === null ? null : now }));
  if (report !== null && receipt.report !== report) setReceipt({ report, at: now });
  const updatedAt = report?.updatedAt ?? receipt.at;
  const age = updatedAt ? pulseAge(updatedAt, now) : null;
  const [tab, setTab] = useState<PulseTab>("devices");
  const [range, setRange] = useState(() => ({ days: 7, window: usageWindow(7) }));
  const [machineId, setMachineId] = useState<EnvironmentId | null>(null);
  const selected = machineId ? new Set([machineId]) : null;
  const usage = useUsage(range.window, selected);
  const connected = environments.filter(
    (environment) => environment.connection.phase === "connected",
  );
  const simulators = useAtomValue(
    deviceCount(JSON.stringify(connected.map((environment) => environment.environmentId))),
  );
  const shipping = usePulseShipping(
    connected.filter((env) => env.serverConfig !== null).map((env) => env.environmentId),
    environments.some((env) => env.connection.phase !== "connected" && env.serverConfig !== null),
  );
  const section = <Key extends PulseSection>(key: Key) =>
    report?.notConnected?.includes(key) ? undefined : report?.[key];
  const feedStatus = feed.loading
    ? "Loading…"
    : pulsePath && report === null
      ? "Offline"
      : "Not connected";
  const status = (key: PulseSection) =>
    !report?.notConnected?.includes(key) && (key === "services" || key === "subscriptions")
      ? feedStatus
      : "Not connected";
  const phone = section("phone");
  const ledger = section("ledger");
  const wallets = section("wallets");
  const subscriptions = section("subscriptions");
  const sites = section("sites");
  const services = section("services");
  const gateway = section("gateway");
  const deviceNumbers = [
    phone === undefined ? undefined : 1,
    simulators,
    ledger?.filter((slot) => slot.state !== "recent").length,
  ];
  const modelCount = usage.selectedEnvironments.some((env) => hasUsageSource(env.summary))
    ? usage.merged.models.length
    : undefined;
  const alerts: Record<Exclude<PulseTab, "all">, number> = {
    machines: environments.length - connected.length,
    devices: ledger?.filter((slot) => slot.state === "queued").length ?? 0,
    usage:
      (gateway?.filter((row) => row.errors > 0 || (row.cap > 0 && row.requests >= row.cap))
        .length ?? 0) + usage.selectedEnvironments.filter((env) => env.error !== null).length,
    wallets: wallets?.filter((wallet) => wallet.low).length ?? 0,
    analytics: 0,
    shipping:
      shipping.entries.filter((pull) => pull.checksState === "failing").length +
      Number(shipping.incomplete),
  };
  const counts: Record<Exclude<PulseTab, "all">, number | undefined> = {
    machines: environments.length,
    devices: sumKnownCounts(deviceNumbers),
    usage: sumKnownCounts([modelCount, gateway?.length]),
    wallets: sumKnownCounts([wallets?.length, subscriptions?.length]),
    analytics: sites?.length,
    shipping: shipping.available ? shipping.entries.length : undefined,
  };
  const allAlerts =
    Object.values(alerts).reduce((sum, count) => sum + count, 0) +
    (services?.filter((service) => !service.healthy).length ?? 0);
  const allCount = sumKnownCounts([...Object.values(counts), services?.length]);
  const unavailableStatus = {
    all: feedStatus,
    machines: "Not connected",
    devices: status("ledger"),
    usage: usage.isPending ? "Loading…" : "Not connected",
    wallets: status("subscriptions"),
    analytics: status("sites"),
    shipping: shipping.status,
  };
  const shows = (key: PulseTab) => tab === "all" || tab === key;

  function refreshUsage() {
    const window = usageWindow(range.days);
    setRange({ days: range.days, window });
    void usage.refresh(window);
  }
  function refresh() {
    feed.refreshReport();
    if (shows("devices")) {
      for (const env of connected) appAtomRegistry.refresh(deviceHostProbeAtom(env.environmentId));
    }
    if (shows("usage")) refreshUsage();
    if (shows("shipping")) shipping.refresh();
  }
  return (
    <SidebarInset
      {...workspaceAreaProps("space", 1, "Pulse")}
      role="main"
      className="relative h-dvh min-h-0 min-w-0 overflow-hidden overscroll-y-none"
    >
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <div className={styles["pulse-canvas"]} data-workspace-pulse="">
        <div className={styles["pulse-content"]}>
          <h1>Pulse</h1>
          <div className={styles["pulse-intro"]}>
            {updatedAt && age ? (
              <div>
                Last updated{" "}
                <time dateTime={updatedAt}>
                  {new Date(updatedAt).toLocaleTimeString(formattingLocale, {
                    hour: "2-digit",
                    minute: "2-digit",
                    hourCycle: "h23",
                    timeZoneName: "short",
                  })}
                </time>
                {" · "}
                {age}
                {report === null && " · Offline"}
              </div>
            ) : (
              <span>Pulse feed · {feedStatus}</span>
            )}
            <Button variant="outline" size="sm" aria-label="Refresh Pulse" onClick={refresh}>
              <RefreshCwIcon aria-hidden />
              Refresh
            </Button>
          </div>
          <nav className={styles["pulse-nav"]} aria-label="Pulse sections">
            {tabs.map(([key, title]) => {
              const count = key === "all" ? allCount : counts[key];
              const alert = key === "all" ? allAlerts : alerts[key];
              const more =
                (key === "shipping" || key === "all") && shipping.more && count !== undefined;
              const label =
                count === undefined
                  ? unavailableStatus[key].toLowerCase()
                  : `${count}${more ? "+" : ""}`;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={key === tab}
                  aria-label={`${title}, ${label}${alert > 0 ? `, ${alert} ${alert === 1 ? "alert" : "alerts"}` : ""}`}
                  onClick={() => setTab(key)}
                >
                  {alert > 0 ? <i aria-hidden /> : null}
                  {title}
                  <small aria-hidden>{count === undefined ? "–" : label}</small>
                </button>
              );
            })}
          </nav>
          {shows("machines") && (
            <Panel title="Machines">
              {environments.map((env) => (
                <div key={env.environmentId} className={styles["pulse-row"]}>
                  <LaptopIcon />
                  <span>{env.label}</span>
                  <small>{env.connection.phase === "connected" ? "Connected" : "Offline"}</small>
                </div>
              ))}
              {!environments.length && <p className={styles["pulse-empty"]}>No linked machines</p>}
            </Panel>
          )}
          {shows("devices") && (
            <section className={styles["pulse-panel"]}>
              <h2>Devices &amp; test hub</h2>
              <div className={styles["pulse-surface"]}>
                {phone ? (
                  <PhoneReport phone={phone} />
                ) : (
                  <FeedStatus status={status("phone")} title="Phone status" />
                )}
              </div>
              <div className={styles["pulse-surface"]}>
                <h3>Simulators &amp; emulators</h3>
                {connected.map((env) => (
                  <EnvironmentDevices
                    key={env.environmentId}
                    environmentId={env.environmentId}
                    label={env.label}
                  />
                ))}
                {!connected.length && (
                  <p className={styles["pulse-empty"]}>
                    {environments.length > 0 ? "Offline" : "Not connected"}
                  </p>
                )}
              </div>
              <div className={styles["pulse-surface"]}>
                {ledger ? (
                  <LedgerReport slots={ledger} />
                ) : (
                  <FeedStatus status={status("ledger")} title="Device ledger" />
                )}
              </div>
            </section>
          )}
          {shows("usage") && (
            <UsagePanel
              report={gateway}
              status={status("gateway")}
              usage={usage}
              days={range.days}
              setDays={(days) => setRange({ days, window: usageWindow(days) })}
              machineId={machineId}
              setMachineId={setMachineId}
              environments={environments}
            />
          )}
          {shows("wallets") && (
            <Panel title="Wallets & subscriptions">
              <WalletReport
                wallets={wallets}
                subscriptions={subscriptions}
                walletsStatus={status("wallets")}
                subscriptionsStatus={status("subscriptions")}
              />
            </Panel>
          )}
          {shows("analytics") && (
            <Panel title="Website analytics">
              {sites ? (
                <AnalyticsReport sites={sites} />
              ) : (
                <FeedStatus status={status("sites")} title="Website traffic" />
              )}
            </Panel>
          )}
          {shows("shipping") && (
            <Panel title="Open pull requests">
              <PulseShipping shipping={shipping} />
            </Panel>
          )}
          {tab === "all" && (
            <Panel title="Services">
              {services === undefined ? (
                <FeedStatus status={status("services")} title="Service status" />
              ) : services.length === 0 ? (
                <p className={styles["pulse-empty"]}>No services reported</p>
              ) : (
                services.map((service) => (
                  <div key={service.name} className={styles["pulse-row"]}>
                    <ActivityIcon />
                    <span>{service.name}</span>
                    <small className={service.healthy ? undefined : styles["pulse-warning"]}>
                      {service.healthy ? "Running" : "Crashed"}
                    </small>
                  </div>
                ))
              )}
            </Panel>
          )}
        </div>
      </div>
    </SidebarInset>
  );
}

function sumKnownCounts(counts: ReadonlyArray<number | undefined>) {
  const known = counts.filter((count) => count !== undefined);
  return known.length === 0 ? undefined : known.reduce((total, count) => total + count, 0);
}
