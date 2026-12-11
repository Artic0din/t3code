import styles from "./pulse.module.css";
import type { DeviceSession, EnvironmentId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { formatPercent, formatTokens, formatUsd, makeWindow } from "@t3tools/shared/usageFormat";
import { useAtomMount } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { T, Var, useGT, useLocale } from "gt-react";
import {
  ActivityIcon,
  ArrowUpRightIcon,
  LaptopIcon,
  RefreshCwIcon,
  SmartphoneIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { SidebarInset } from "../components/ui/sidebar";
import { isElectron } from "../env";
import { useFormattingLocale } from "../i18n/I18nProvider";
import { useNowMinute } from "../hooks/useNowMinute";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { deviceHostProbeAtom, NO_DEVICE_PROBE_ATOM, useDeviceState } from "../state/device";
import { useEnvironments } from "../state/environments";
import { useQuietThreadShells, useThreadShell } from "../state/entities";
import { useUsage } from "../state/usage";
import { buildThreadRouteParams } from "../threadRoutes";
import { isModelCostUnknown } from "@t3tools/shared/usageMerge";
import {
  AnalyticsReport,
  GatewayReport,
  LedgerReport,
  PhoneReport,
  WalletReport,
} from "./PulseReports";
import { usePulseReport, type PulseReport } from "./pulseFeed";
import { pulseDeviceHosts } from "./pulseDevices";

type PulseTab = "all" | "machines" | "devices" | "usage" | "wallets" | "analytics" | "shipping";

function Panel({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className={styles["pulse-panel"]}>
      <h2>{title}</h2>
      <div className={styles["pulse-surface"]}>{children}</div>
    </section>
  );
}

function FeedStatus({ title, loading }: { title: ReactNode; loading: boolean }) {
  return (
    <div className={styles["pulse-row"]}>
      <span>{title}</span>
      <small>{loading ? <T>Loading…</T> : <T>Offline</T>}</small>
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
      {shell?.title || <T>Open thread</T>}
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
        <small>
          <T>Loading devices…</T>
        </small>
      </div>
    );
  const hosts = pulseDeviceHosts(state);
  if (!hosts.length)
    return (
      <div className={styles["pulse-row"]}>
        <span>{label}</span>
        <small>
          <T>No device hosts</T>
        </small>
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
              <small>{device.booted ? <T>Free</T> : <T>Shut down</T>}</small>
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
          <small>
            <T>Outside current inventory</T>
          </small>
          <SessionLink environmentId={environmentId} session={session} />
        </div>
      ))}
      {!devices.length && !missing.length && (
        <p className={styles["pulse-empty"]}>
          {state.hostStatuses[host.id]?.detail || <T>No devices reported</T>}
        </p>
      )}
    </div>
  ));
}

function UsagePanel({ report, loading }: { report: PulseReport | null; loading: boolean }) {
  const locale = useLocale();
  const gt = useGT();
  const [range, setRange] = useState(() => ({ days: 7, window: makeWindow(7) }));
  const [machineId, setMachineId] = useState<EnvironmentId | null>(null);
  const { environments } = useEnvironments();
  const selected = machineId ? new Set([machineId]) : null;
  const usage = useUsage(range.window, selected);
  const answered = usage.selectedEnvironments.some((env) => env.summary !== null);
  const failures = usage.selectedEnvironments.filter((env) => env.error !== null);
  const unpricedShare = formatPercent(usage.merged.costQuality.unpricedShare, undefined, locale);
  const allUnpriced =
    usage.merged.models.length > 0 && usage.merged.models.every(isModelCostUnknown);
  return (
    <Panel title={<T>Model gateway</T>}>
      <div className={styles["pulse-row"]}>
        <strong>
          <T>Model usage</T>
        </strong>
        <select
          aria-label={gt`Machine`}
          value={machineId ?? ""}
          onChange={(event) =>
            setMachineId(
              environments.find((env) => env.environmentId === event.target.value)?.environmentId ??
                null,
            )
          }
        >
          <option value="">{gt`All machines`}</option>
          {environments.map((env) => (
            <option key={env.environmentId} value={env.environmentId}>
              {env.label}
            </option>
          ))}
        </select>
        <select
          aria-label={gt`Date range`}
          value={range.days}
          onChange={(event) => {
            const days = Number(event.target.value);
            setRange({ days, window: makeWindow(days, undefined, days === 1 ? "hour" : "day") });
          }}
        >
          <option value={1}>{gt`24 hours`}</option>
          <option value={7}>{gt`7 days`}</option>
          <option value={30}>{gt`30 days`}</option>
        </select>
        <button
          type="button"
          aria-label={gt`Refresh usage`}
          className={styles["pulse-refresh"]}
          onClick={() => {
            const nextWindow = makeWindow(range.days, undefined, range.days === 1 ? "hour" : "day");
            setRange({ days: range.days, window: nextWindow });
            void usage.refresh(nextWindow);
          }}
        >
          <RefreshCwIcon />
        </button>
      </div>
      {failures.map((env) => (
        <p role="status" key={env.environmentId} className={styles["pulse-empty"]}>
          {env.label} · {env.error}
        </p>
      ))}
      {usage.isPartial || usage.isPending ? (
        <p role="status" className={styles["pulse-empty"]}>
          <T>Loading usage…</T>
        </p>
      ) : answered ? (
        <>
          <div className={styles["pulse-figures"]}>
            <div>
              <small>
                <T>Spend</T>
              </small>
              <strong>
                {allUnpriced ? <T>Unpriced</T> : formatUsd(usage.merged.costUsd, locale)}
              </strong>
            </div>
            <div>
              <small>
                <T>Tokens</T>
              </small>
              <strong>{formatTokens(usage.merged.totalTokens, locale)}</strong>
            </div>
          </div>
          {!allUnpriced && usage.merged.costQuality.unpricedShare > 0 ? (
            <p className={styles["pulse-empty"]}>
              <T>
                API estimate excludes <Var>{unpricedShare}</Var> unpriced records.
              </T>
            </p>
          ) : null}
          {usage.merged.models.map((model) => (
            <div
              key={JSON.stringify([model.provider, model.model])}
              className={styles["pulse-row"]}
            >
              <div className={styles["pulse-row-title"]}>
                {model.model}
                <small>{model.provider}</small>
              </div>
              <span>{formatTokens(model.totalTokens, locale)}</span>
              <span>
                {isModelCostUnknown(model) ? <T>Unpriced</T> : formatUsd(model.costUsd, locale)}
              </span>
              <small>
                {isModelCostUnknown(model) ? null : formatPercent(model.costShare, 1, locale)}
              </small>
            </div>
          ))}
        </>
      ) : failures.length === 0 ? (
        <p className={styles["pulse-empty"]}>
          <T>No usage reported</T>
        </p>
      ) : null}
      {report?.gateway ? (
        <GatewayReport rows={report.gateway} />
      ) : (
        <FeedStatus loading={loading} title={<T>Gateway caps and errors</T>} />
      )}
      <Link to="/usage" className={[styles["pulse-row"], styles["pulse-link"]].join(" ")}>
        <T>Open usage</T>
        <ArrowUpRightIcon />
      </Link>
    </Panel>
  );
}

function Shipping() {
  const threads = useQuietThreadShells();
  const urls = new Set<string>();
  const rows = threads
    .filter((thread) => !thread.archivedAt && !thread.deletedAt)
    .flatMap((thread) =>
      thread.pullRequests.flatMap((pull) => {
        if (
          pull.snapshot?.state !== "open" ||
          pull.source === "stack-dismissed" ||
          urls.has(pull.url)
        )
          return [];
        urls.add(pull.url);
        return [{ pull, title: pull.snapshot.title, thread }];
      }),
    );
  return (
    <Panel title={<T>Open pull requests</T>}>
      {rows.map(({ pull, title, thread }) => (
        <Link
          className={styles["pulse-row"]}
          key={pull.url}
          to="/pull-requests"
          search={{
            state: "open",
            involvement: "all",
            repository: pull.repository,
            number: pull.number,
            selectedHost: pull.host,
            selectedProjectId: thread.projectId,
            selectedEnvironmentId: thread.environmentId,
          }}
        >
          <div className={styles["pulse-row-title"]}>
            {title}
            <small>{thread.title}</small>
          </div>
          <ArrowUpRightIcon />
        </Link>
      ))}
      {rows.length === 0 && (
        <p className={styles["pulse-empty"]}>
          <T>No open pull requests</T>
        </p>
      )}
    </Panel>
  );
}

export function PulsePage() {
  const gt = useGT();
  const formattingLocale = useFormattingLocale();
  const now = useNowMinute() + ":00.000Z";
  const { environments } = useEnvironments();
  const { report, loading, refreshReport } = usePulseReport(
    import.meta.env.VITE_WORKSPACE_PULSE_PATH,
  );
  const [tab, setTab] = useState<PulseTab>("devices");
  const connected = environments.filter((env) => env.connection.phase === "connected");
  const tabs: ReadonlyArray<readonly [PulseTab, string]> = [
    ["all", gt`All`],
    ["machines", gt`Machines`],
    ["devices", gt`Devices`],
    ["usage", gt`Usage`],
    ["wallets", gt`Wallets`],
    ["analytics", gt`Analytics`],
    ["shipping", gt`Shipping`],
  ];
  const lowWallets = report?.wallets?.filter((wallet) => wallet.low).length ?? 0;
  const counts: Partial<Record<PulseTab, { count: number; alert?: boolean }>> = {
    devices: { count: report?.ledger?.filter((slot) => slot.state !== "recent").length ?? 0 },
    wallets: { count: lowWallets, alert: lowWallets > 0 },
    analytics: { count: report?.sites?.length ?? 0 },
  };
  const shows = (key: PulseTab) => tab === "all" || tab === key;
  function refresh() {
    refreshReport();
    if (shows("devices"))
      for (const env of connected) {
        appAtomRegistry.refresh(deviceHostProbeAtom(env.environmentId));
      }
  }
  return (
    <SidebarInset
      {...workspaceAreaProps("space", 1, gt`Pulse`)}
      role="main"
      className="relative h-dvh min-h-0 min-w-0 overflow-hidden overscroll-y-none"
    >
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <div className={styles["pulse-canvas"]} data-workspace-pulse="">
        <div className={styles["pulse-content"]}>
          <h1>
            <T>Pulse</T>
          </h1>
          <div className={styles["pulse-intro"]}>
            <p>
              <T>Live across your machines, wallets, sites, and GitHub</T> ·{" "}
              <time dateTime={now}>
                {new Date(now).toLocaleTimeString(formattingLocale, {
                  hour: "2-digit",
                  minute: "2-digit",
                  hourCycle: "h23",
                  timeZoneName: "short",
                })}
              </time>
            </p>
            {(shows("devices") || import.meta.env.VITE_WORKSPACE_PULSE_PATH) && (
              <button
                type="button"
                className={styles["pulse-refresh"]}
                aria-label={gt`Refresh Pulse`}
                onClick={refresh}
              >
                <RefreshCwIcon />
                <T>Refresh</T>
              </button>
            )}
          </div>
          <nav className={styles["pulse-nav"]} aria-label={gt`Pulse sections`}>
            {tabs.map(([key, title]) => (
              <button
                key={key}
                type="button"
                aria-pressed={key === tab}
                onClick={() => setTab(key)}
              >
                {counts[key]?.alert ? <i aria-hidden /> : null}
                {title}
                {counts[key]?.count ? <small>{counts[key].count}</small> : null}
              </button>
            ))}
          </nav>
          {shows("machines") && (
            <Panel title={<T>Machines</T>}>
              {environments.map((env) => (
                <div key={env.environmentId} className={styles["pulse-row"]}>
                  <LaptopIcon />
                  <span>{env.label}</span>
                  <small>
                    {env.connection.phase === "connected" ? <T>Connected</T> : <T>Offline</T>}
                  </small>
                </div>
              ))}
              {!environments.length && (
                <p className={styles["pulse-empty"]}>
                  <T>No linked machines</T>
                </p>
              )}
            </Panel>
          )}
          {shows("devices") && (
            <section className={styles["pulse-panel"]}>
              <h2>
                <T>Devices &amp; test hub</T>
              </h2>
              <div className={styles["pulse-surface"]}>
                {report?.phone ? (
                  <PhoneReport phone={report.phone} />
                ) : (
                  <FeedStatus loading={loading} title={<T>Phone status</T>} />
                )}
              </div>
              <div className={styles["pulse-surface"]}>
                <h3>
                  <T>Simulators &amp; emulators</T>
                </h3>
                {connected.map((env) => (
                  <EnvironmentDevices
                    key={env.environmentId}
                    environmentId={env.environmentId}
                    label={env.label}
                  />
                ))}
                {!connected.length && (
                  <p className={styles["pulse-empty"]}>
                    <T>No connected machines</T>
                  </p>
                )}
              </div>
              <div className={styles["pulse-surface"]}>
                {report?.ledger ? (
                  <LedgerReport slots={report.ledger} />
                ) : (
                  <FeedStatus loading={loading} title={<T>Device ledger</T>} />
                )}
              </div>
            </section>
          )}
          {shows("usage") && <UsagePanel report={report} loading={loading} />}
          {shows("wallets") && (
            <Panel title={<T>Wallets &amp; subscriptions</T>}>
              {loading ? (
                <p className={styles["pulse-empty"]}>
                  <T>Loading…</T>
                </p>
              ) : (
                <WalletReport wallets={report?.wallets} subscriptions={report?.subscriptions} />
              )}
            </Panel>
          )}
          {shows("analytics") && (
            <Panel title={<T>Website analytics</T>}>
              {report?.sites ? (
                <AnalyticsReport sites={report.sites} />
              ) : (
                <FeedStatus loading={loading} title={<T>Website traffic</T>} />
              )}
            </Panel>
          )}
          {shows("shipping") && <Shipping />}
          {tab === "all" && (
            <Panel title={<T>Services</T>}>
              {report?.services ? (
                report.services.map((service) => (
                  <div key={service.name} className={styles["pulse-row"]}>
                    <ActivityIcon />
                    <span>{service.name}</span>
                    <small className={service.healthy ? undefined : styles["pulse-warning"]}>
                      {service.healthy ? <T>Running</T> : <T>Crashed</T>}
                    </small>
                  </div>
                ))
              ) : (
                <FeedStatus loading={loading} title={<T>Service status</T>} />
              )}
            </Panel>
          )}
        </div>
      </div>
    </SidebarInset>
  );
}
