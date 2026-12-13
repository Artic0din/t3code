/* oxlint-disable t3code/no-untranslated-copy -- Legacy workspace labels are English-only. */
import { useGT } from "gt-react";
import styles from "./pulse.module.css";
import {
  USAGE_CONTRACT_VERSION,
  resolveEnvironmentMachineKind,
  type DeviceSession,
  type DeviceSummary,
  type EnvironmentId,
  type UsageSummary,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { formatPercent, formatTokens, formatUsd, makeWindow } from "@t3tools/shared/usageFormat";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import {
  ActivityIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  ChevronRightIcon,
  RotateCwIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { AsyncResult, Atom } from "effect/reactivity";

import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { Button } from "../components/ui/button";
import { SidebarInset } from "../components/ui/sidebar";
import { environmentCatalog } from "../connection/catalog";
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
import {
  useEnvironmentProviders,
  useEnvironments,
  type EnvironmentPresentation,
} from "../state/environments";
import { useThreadShell } from "../state/entities";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";
import { useUsage, type UsageView } from "../state/usage";
import { buildThreadRouteParams } from "../threadRoutes";
import {
  isCompatibleUsageContractVersion,
  isModelCostUnknown,
  type ModelTotals,
} from "@t3tools/shared/usageMerge";
import { GatewayReport, LedgerReport, PhoneReport, WalletReport } from "./PulseReports";
import { usePulseReport, type PulseReport, type PulseSection } from "./pulseFeed";
import { EnvironmentMachineIcon } from "../components/EnvironmentMachineIcon";
import { PulseTrend } from "./PulseTrend";
import { PulseDisclosure } from "./PulseDisclosure";
import { pulseUsageGroups } from "./pulseUsage";
import { PulseShipping, usePulseShipping } from "./PulseShipping";
import { pulseAge } from "./pulseReportData";
import { pulseDeviceHosts } from "./pulseDevices";

const tabs = [
  ["all", "All"],
  ["machines", "Machines"],
  ["devices", "Devices"],
  ["usage", "Usage"],
  ["wallets", "Wallets"],
  ["shipping", "Shipping"],
] as const;
type PulseTab = (typeof tabs)[number][0];
/** The tabs whose count shows, and isn't only announced. */
const countedTabs: ReadonlySet<PulseTab> = new Set(["devices", "wallets"]);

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

const unreachableMachines = Atom.family((key: string) =>
  Atom.make((get) => {
    const unreachable = new Set<EnvironmentId>();
    for (const id of JSON.parse(key) as ReadonlyArray<EnvironmentId>) {
      const failure = AsyncResult.getOrElse(
        get(environmentCatalog.stateAtom(id)),
        () => null,
      )?.lastFailure;
      if (
        failure?.failureCause === "origin_unreachable" ||
        failure?.reason === "endpoint-unavailable" ||
        failure?.reason === "network" ||
        failure?.reason === "timeout" ||
        failure?.reason === "transport"
      ) {
        unreachable.add(id);
      }
    }
    return unreachable;
  }),
);

function Panel({
  title,
  children,
  freshness,
  note,
  footer,
}: {
  title: ReactNode;
  children: ReactNode;
  freshness?: ReactNode;
  note?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <section className={styles["pulse-panel"]}>
      <div className={styles["pulse-heading"]}>
        <h2>{title}</h2>
        {freshness}
        {note}
      </div>
      <div className={styles["pulse-surface"]}>{children}</div>
      {footer && <div className="mt-2.5 text-xs text-muted-foreground">{footer}</div>}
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
      <ArrowRightIcon />
    </Link>
  );
}

const PLATFORM_NAMES = { ios: "iOS", android: "Android" } as const;

// Most hosts already lead with the platform ("iOS 27.0"); some send the number alone.
function platformVersion({ platform, version }: DeviceSummary) {
  const name = PLATFORM_NAMES[platform];
  return version.startsWith(name) ? version : `${name} ${version}`;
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
        {devices.length > 0 && (
          <small className={styles["pulse-mono"]}>
            {[
              [devices.filter(({ device }) => device.booted).length, "booted"],
              [devices.filter(({ holders }) => holders.length > 0).length, "in use"],
              [
                devices.filter(({ device, holders }) => device.booted && holders.length === 0)
                  .length,
                "idle",
              ],
            ]
              .map((part) => part.join(" "))
              .join(" · ")}
          </small>
        )}
      </div>
      {devices.map(({ device, holders }) => (
        <div className={styles["pulse-row"]} key={JSON.stringify([device.platform, device.id])}>
          <span aria-hidden className={styles["pulse-picture"]} />
          <div className={styles["pulse-row-title"]}>
            {device.name}
            <small className={styles["pulse-mono"]}>{platformVersion(device)} · Sim</small>
          </div>
          <div className={styles["pulse-claims"]}>
            <small
              className={styles["pulse-state"]}
              data-state={holders.length > 0 ? "active" : undefined}
            >
              {holders.length > 0 ? "Testing" : device.booted ? "Free" : "Shut down"}
            </small>
            {holders.map((session) => (
              <SessionLink key={session.threadId} environmentId={environmentId} session={session} />
            ))}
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

function supportsUsage(summary: UsageSummary) {
  return isCompatibleUsageContractVersion(summary.contractVersion, USAGE_CONTRACT_VERSION);
}

function hasUsageSource(summary: UsageSummary | null) {
  return (
    summary !== null &&
    supportsUsage(summary) &&
    (summary.buckets.length > 0 ||
      summary.sources.some((source) => source.status === "ok" || source.status === "partial"))
  );
}

function usageProblems({ summary, error }: UsageView["selectedEnvironments"][number]) {
  if (error) return [error];
  if (summary === null) return [];
  if (!supportsUsage(summary)) return ["Usage unavailable for this server version"];
  return [
    ...new Set(
      summary.sources.flatMap((source) =>
        source.status === "failed" ? [source.message ?? "Could not read usage source"] : [],
      ),
    ),
  ];
}

const machineStatus: Record<EnvironmentPresentation["connection"]["phase"], string> = {
  connected: "Connected",
  offline: "Offline",
  connecting: "Connecting",
  reconnecting: "Connecting",
  available: "Available",
  error: "Connection failed",
  unsupported: "Unsupported",
};

function SourceTime({
  timestamp,
  now,
  label,
  locale,
  viewedAt,
}: {
  timestamp: string | null;
  now: string;
  label: string;
  locale: string | undefined;
  viewedAt: string;
}) {
  const age = timestamp ? pulseAge(timestamp, now) : null;
  const time = timestamp && age ? timestamp : viewedAt;
  return (
    <span>
      {age ? label : "No successful update · Viewed at"}{" "}
      <time dateTime={time}>
        {new Date(time).toLocaleTimeString(locale, {
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
          timeZoneName: "short",
        })}
      </time>
      {age && ` · ${age}`}
    </span>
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
  openDetails,
  report,
  status,
  usage,
  days,
  setDays,
  machineId,
  setMachineId,
  environments,
  freshness,
}: {
  openDetails: (() => void) | undefined;
  report: PulseReport["gateway"];
  status: string;
  usage: UsageView;
  days: number;
  setDays: (days: number) => void;
  machineId: EnvironmentId | null;
  setMachineId: (machineId: EnvironmentId | null) => void;
  environments: ReturnType<typeof useEnvironments>["environments"];
  freshness?: ReactNode;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const providers = useEnvironmentProviders();
  const nativeGroups =
    openDetails || usage.isPending || usage.isPartial
      ? []
      : pulseUsageGroups(usage.selectedEnvironments, providers);
  const answered = usage.selectedEnvironments.some((env) => hasUsageSource(env.summary));
  const failures = usage.selectedEnvironments.flatMap((env) =>
    usageProblems(env).map((message) => ({ env, message })),
  );
  const unpricedShare = formatPercent(usage.merged.costQuality.unpricedShare, undefined, locale);
  const allUnpriced =
    usage.merged.models.length > 0 && usage.merged.models.every(isModelCostUnknown);
  return (
    <Panel
      title="Model usage"
      freshness={freshness}
      note={
        openDetails && (
          <Button size="xs" variant="ghost" onClick={openDetails}>
            {gt`View breakdown`} <ChevronRightIcon />
          </Button>
        )
      }
    >
      <div className={styles["pulse-row"]}>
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
      {failures.map(({ env, message }) => (
        <p
          role="status"
          key={JSON.stringify([env.environmentId, message])}
          className={styles["pulse-empty"]}
        >
          {env.label} · {message}
        </p>
      ))}
      {usage.isPartial || usage.isPending ? (
        <p role="status" className={styles["pulse-empty"]}>
          Loading usage…
        </p>
      ) : answered ? (
        <>
          <div className={styles["pulse-figures"]}>
            <div className="grid gap-4">
              <div className="grid gap-0.5">
                <small>Tokens</small>
                <strong>{formatTokens(usage.merged.totalTokens, locale)}</strong>
              </div>
              <div className="grid gap-0.5">
                <small>Spend</small>
                <strong>
                  {allUnpriced ? "Unpriced" : formatUsd(usage.merged.costUsd, locale)}
                </strong>
              </div>
            </div>
            {usage.shown && <PulseTrend shown={usage.shown} />}
          </div>
          {!allUnpriced && usage.merged.costQuality.unpricedShare > 0 ? (
            <p className={styles["pulse-empty"]}>
              API estimate excludes {unpricedShare} unpriced records.
            </p>
          ) : null}
          {openDetails ? null : nativeGroups.length === 0 ? (
            <UsageModels
              models={usage.merged.models}
              spend={usage.merged.costUsd}
              locale={locale}
              showProvider
            />
          ) : (
            <>
              <h3>Native models</h3>
              {nativeGroups.map(({ key, title, environment, models }) => (
                <PulseDisclosure key={key} title={title} detail={environment} defaultOpen>
                  <UsageModels models={models} spend={usage.merged.costUsd} locale={locale} />
                </PulseDisclosure>
              ))}
            </>
          )}
        </>
      ) : failures.length === 0 ? (
        <p className={styles["pulse-empty"]}>Not connected</p>
      ) : null}
      {!openDetails && (
        <>
          {report ? (
            <GatewayReport rows={report} />
          ) : (
            <FeedStatus status={status} title="Gateway caps and errors" />
          )}
          <Link to="/usage" className={[styles["pulse-row"], styles["pulse-link"]].join(" ")}>
            Open usage
            <ArrowUpRightIcon />
          </Link>
        </>
      )}
    </Panel>
  );
}

function usageWindow(days: number) {
  return makeWindow(days, undefined, days === 1 ? "hour" : "day");
}

export function PulsePage() {
  const gt = useGT();
  const formattingLocale = useFormattingLocale();
  const now = useNowMinute() + ":00.000Z";
  const { environments } = useEnvironments();
  const pulsePath = import.meta.env.VITE_WORKSPACE_PULSE_PATH;
  const feed = usePulseReport(pulsePath);
  const { report } = feed;
  const [receipt, setReceipt] = useState(() => ({ report, at: report === null ? null : now }));
  if (report !== null && receipt.report !== report) setReceipt({ report, at: now });
  const [viewedAt] = useState(now);
  const feedTime = report?.updatedAt ?? receipt.report?.updatedAt ?? receipt.at;
  const [tab, setTab] = useState<PulseTab>("all");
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
  const shows = (key: PulseTab) => tab === "all" || tab === key;
  const unreachable = useAtomValue(
    unreachableMachines(
      JSON.stringify(
        environments
          .filter((env) => env.connection.phase === "reconnecting")
          .map((env) => env.environmentId),
      ),
    ),
  );
  const machinePhases = environments.map((env) => ({
    ...env,
    phase: unreachable.has(env.environmentId) ? ("offline" as const) : env.connection.phase,
  }));
  const offlineMachines = machinePhases.filter((env) => env.phase === "offline");
  const shipping = usePulseShipping(
    environments,
    shows("shipping"),
    machinePhases.filter(({ phase }) => phase !== "connected" && phase !== "connecting"),
  );

  const machineSnapshot = JSON.stringify(
    machinePhases.map((env) => [env.environmentId, env.phase]),
  );
  const [machineObservation, setMachineObservation] = useState({
    snapshot: machineSnapshot,
    at: now,
  });
  if (machineObservation.snapshot !== machineSnapshot) {
    setMachineObservation({ snapshot: machineSnapshot, at: now });
  }
  const askMachine = useAtomQueryRunner(serverEnvironment.hostResources, {
    refresh: true,
    reportFailure: false,
  });
  const retryMachine = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  const machineTime = environments.length > 0 ? machineObservation.at : null;
  const usageTime = usage.selectedEnvironments.reduce<string | null>((latest, { summary }) => {
    if (!summary || !hasUsageSource(summary)) return latest;
    return latest === null || Date.parse(summary.readAt) > Date.parse(latest)
      ? summary.readAt
      : latest;
  }, null);
  const section = <Key extends PulseSection>(key: Key) =>
    report?.notConnected?.includes(key) ? undefined : report?.[key];
  const feedStatus = feed.loading
    ? "Loading…"
    : pulsePath && report === null
      ? "Offline"
      : "Not connected";
  const phone = section("phone");
  const ledger = section("ledger");
  const wallets = section("wallets");
  const subscriptions = section("subscriptions");
  const services = section("services");
  const gateway = section("gateway");
  const queued = ledger?.filter((slot) => slot.state !== "recent").length;
  // The feed sends an empty ledger while no agent has reported, which says nothing about devices.
  const ledgerCount = ledger?.length ? queued : undefined;
  const modelCount = usage.selectedEnvironments.some((env) => hasUsageSource(env.summary))
    ? usage.merged.models.length
    : undefined;
  const alerts: Record<Exclude<PulseTab, "all">, number> = {
    machines: offlineMachines.length,
    devices: ledger?.filter((slot) => slot.state === "queued").length ?? 0,
    usage:
      (gateway?.filter((row) => row.errors > 0 || (row.cap > 0 && row.requests >= row.cap))
        .length ?? 0) +
      usage.selectedEnvironments.filter((env) => usageProblems(env).length > 0).length,
    wallets: wallets?.filter((wallet) => wallet.low).length ?? 0,
    shipping:
      shipping.entries.filter((pull) => pull.checksState === "failing").length +
      Number(shipping.incomplete),
  };
  const counts: Record<Exclude<PulseTab, "all">, number | undefined> = {
    machines: environments.length,
    devices: ledgerCount ?? simulators ?? (phone ? 1 : undefined),
    usage: gateway?.length ?? modelCount,
    wallets: subscriptions?.length,
    shipping: shipping.available ? shipping.entries.length : undefined,
  };
  const allAlerts =
    Object.values(alerts).reduce((sum, count) => sum + count, 0) +
    (services?.filter((service) => !service.healthy).length ?? 0);
  const allCount = sumKnownCounts([...Object.values(counts), services?.length]);
  const unavailableStatus = {
    all: feedStatus,
    machines: "Not connected",
    devices: feedStatus,
    usage: usage.isPending ? "Loading…" : "Not connected",
    wallets: feedStatus,
    shipping: shipping.status,
  };
  const freshness = (timestamp: string | null, label: string) => (
    <SourceTime
      timestamp={timestamp}
      now={now}
      label={label}
      locale={formattingLocale}
      viewedAt={viewedAt}
    />
  );
  const times = {
    machines: [machineTime, "Last observed"],
    usage: [usageTime, "Last updated"],
    shipping: [shipping.updatedAt, "Last updated"],
    feed: [feedTime, report?.updatedAt || receipt.report?.updatedAt ? "Last updated" : "Last read"],
  } as const;
  const activeTime =
    tab === "machines" || tab === "usage" || tab === "shipping" ? times[tab] : times.feed;

  function refreshUsage() {
    const window = usageWindow(range.days);
    setRange({ days: range.days, window });
    void usage.refresh(window);
  }
  async function refreshMachines() {
    for (const env of environments) {
      if (env.connection.phase !== "connected") void retryMachine(env.environmentId);
    }
    const answers = await Promise.all(
      connected.map(({ environmentId }) =>
        askMachine({ environmentId, input: {} }, { signal: AbortSignal.timeout(5_000) }),
      ),
    );
    if (answers.some((answer) => answer._tag === "Success")) {
      const at = new Date().toISOString();
      setMachineObservation((current) => ({ ...current, at }));
    }
  }
  function refresh() {
    feed.refreshReport();
    if (shows("machines")) void refreshMachines();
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
          <div className={styles["pulse-intro"]}>
            <h1>Pulse</h1>
            <div>
              {freshness(activeTime[0], activeTime[1])}
              {activeTime === times.feed && report === null && (
                <span> · Pulse feed · {feedStatus}</span>
              )}
            </div>
            <Button variant="outline" size="icon-sm" aria-label="Refresh Pulse" onClick={refresh}>
              <RotateCwIcon aria-hidden />
            </Button>
          </div>
          <nav className={styles["pulse-nav"]} aria-label="Pulse sections">
            {tabs.map(([key, title]) => {
              const count = key === "all" ? allCount : counts[key];
              const alert = key === "all" ? allAlerts : alerts[key];
              const more =
                (key === "shipping" || key === "all") && shipping.truncated && count !== undefined;
              const label =
                count === undefined
                  ? unavailableStatus[key].toLowerCase()
                  : `${count}${more ? "+" : ""}`;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={key === tab}
                  aria-description={`${label}${alert > 0 ? `, ${alert} ${alert === 1 ? "alert" : "alerts"}` : ""}`}
                  onClick={() => setTab(key)}
                >
                  {alert > 0 && key !== "all" ? <i aria-hidden /> : null}
                  {title}
                  {count !== undefined && countedTabs.has(key) ? (
                    <small aria-hidden>{label}</small>
                  ) : null}
                </button>
              );
            })}
          </nav>
          {shows("usage") && (
            <UsagePanel
              openDetails={tab === "all" ? () => setTab("usage") : undefined}
              freshness={tab === "all" && freshness(...times.usage)}
              report={gateway}
              status={feedStatus}
              usage={usage}
              days={range.days}
              setDays={(days) => setRange({ days, window: usageWindow(days) })}
              machineId={machineId}
              setMachineId={setMachineId}
              environments={environments}
            />
          )}
          <div className={tab === "all" ? styles["pulse-overview"] : undefined}>
            {shows("machines") && (
              <Panel
                title="Machines"
                note={
                  <span>
                    {gt`${{ online: connected.length }} of ${{ total: environments.length }} online`}
                  </span>
                }
                footer={tab === "all" && freshness(...times.machines)}
              >
                {machinePhases.map((env) => (
                  <div key={env.environmentId} className={styles["pulse-row"]}>
                    <EnvironmentMachineIcon
                      kind={resolveEnvironmentMachineKind(env.serverConfig)}
                      aria-hidden
                    />
                    <span>{env.label}</span>
                    <small
                      className={styles["pulse-state"]}
                      data-state={
                        env.phase === "connected"
                          ? "good"
                          : env.phase === "error"
                            ? "active"
                            : undefined
                      }
                    >
                      {machineStatus[env.phase]}
                    </small>
                  </div>
                ))}
                {!environments.length && (
                  <p className={styles["pulse-empty"]}>No linked machines</p>
                )}
              </Panel>
            )}
            {shows("devices") && (
              <section className={styles["pulse-panel"]}>
                <div className={styles["pulse-heading"]}>
                  <h2>{tab === "all" ? gt`Devices` : gt`Devices & test hub`}</h2>
                  {tab === "all" ? (
                    <Button size="xs" variant="ghost" onClick={() => setTab("devices")}>
                      {gt`Test hub`} <ChevronRightIcon />
                    </Button>
                  ) : ledger ? (
                    <span>{queued} queued/active in ledger</span>
                  ) : null}
                </div>
                <div className={styles["pulse-surface"]}>
                  {phone ? (
                    <PhoneReport phone={phone} />
                  ) : (
                    <FeedStatus status={feedStatus} title="Phone status" />
                  )}
                </div>
                <div className={[styles["pulse-surface"], styles["pulse-inset"]].join(" ")}>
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
                {(tab !== "all" || !ledger?.length) && (
                  <div className={[styles["pulse-surface"], styles["pulse-inset"]].join(" ")}>
                    {ledger ? (
                      <LedgerReport slots={ledger} />
                    ) : (
                      <FeedStatus status={feedStatus} title="Device ledger" />
                    )}
                  </div>
                )}
                {tab === "all" && ledger && ledger.length > 0 && (
                  <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
                    <span>
                      {gt`${{ active: ledger.filter((slot) => slot.state === "active").length }} active · ${{ queued: alerts.devices }} queued`}
                    </span>
                    <Button size="xs" variant="ghost" onClick={() => setTab("devices")}>
                      {gt`View queue`}
                    </Button>
                  </div>
                )}
              </section>
            )}
          </div>
          {shows("shipping") && (
            <Panel
              title="Open pull requests"
              note={
                tab === "all" && (
                  <Button size="xs" variant="ghost" onClick={() => setTab("shipping")}>
                    {gt`View all pull requests`} <ChevronRightIcon />
                  </Button>
                )
              }
              freshness={tab === "all" && freshness(...times.shipping)}
            >
              <PulseShipping
                shipping={
                  tab === "all" ? { ...shipping, entries: shipping.entries.slice(0, 3) } : shipping
                }
              />
            </Panel>
          )}
          {shows("wallets") && (
            <Panel
              title="Wallets & subscriptions"
              note={
                alerts.wallets > 0 ? (
                  <span className={styles["pulse-warning"]}>
                    {alerts.wallets}{" "}
                    {alerts.wallets === 1 ? "balance needs attention" : "balances need attention"}
                  </span>
                ) : null
              }
            >
              <WalletReport
                wallets={wallets}
                subscriptions={subscriptions}
                subscriptionsStatus={feedStatus}
              />
            </Panel>
          )}
          {tab === "all" && (
            <Panel title="Services">
              {services === undefined ? (
                <FeedStatus status={feedStatus} title="Service status" />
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
