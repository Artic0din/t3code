/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { Link } from "@tanstack/react-router";
import type {
  EnvironmentId,
  ProjectId,
  PullRequestChecksState,
  PullRequestListInput,
  PullRequestState,
} from "@t3tools/contracts";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import { ArrowUpRightIcon } from "lucide-react";
import { useState } from "react";

import {
  pullRequestProjectQueries,
  rememberPullRequestHosts,
  resetPullRequestHosts,
  type PullRequestHostRead,
} from "../components/pullRequest/pullRequestProjectAssignment.logic";
import { Button } from "../components/ui/button";
import { useProjects, useThreadShells } from "../state/entities";
import type { EnvironmentPresentation } from "../state/environments";
import {
  pullRequestEnvironment,
  usePullRequestHostList,
  type EnvironmentQueryTarget,
} from "../state/pullRequests";
import { useAtomCommand } from "../state/use-atom-command";
import styles from "./pulse.module.css";

const FIRST_PAGE = { state: "open", involvement: "all", limit: 30 } as const;
const MAX_PAGE_SIZE = 500;
type Target = EnvironmentQueryTarget<PullRequestListInput>;

type ShippingPull = {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  repository: string;
  host: string;
  number: number;
  title: string;
  url: string;
  state?: PullRequestState | undefined;
  checksState?: PullRequestChecksState | null | undefined;
};

function pullKey(pull: Pick<ShippingPull, "host" | "repository" | "number">) {
  return JSON.stringify([pull.host.toLowerCase(), pull.repository.toLowerCase(), pull.number]);
}

function shippingEntries(
  listed: ReadonlyArray<ShippingPull>,
  threads: ReturnType<typeof useThreadShells>,
) {
  const linked = new Map<string, { pull: ShippingPull; at: string }>();
  for (const thread of threads) {
    for (const link of visibleThreadPullRequests(thread.pullRequests)) {
      const at = link.snapshot?.syncedAt ?? link.linkedAt;
      const key = pullKey(link);
      const previous = linked.get(key);
      if (previous && previous.at > at) continue;
      linked.set(key, {
        at,
        pull: {
          ...link,
          environmentId: thread.environmentId,
          projectId: thread.projectId,
          title: link.snapshot?.title ?? `${link.repository} #${link.number}`,
          state: link.snapshot?.state,
          checksState: link.snapshot?.checksState,
        },
      });
    }
    for (const link of [thread.linkedPullRequest, thread.branchPullRequest]) {
      if (!link) continue;
      const url = URL.parse(link.url);
      if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) continue;
      const pull = {
        ...link,
        environmentId: thread.environmentId,
        host: url.host,
        title: `${link.repository} #${link.number}`,
      };
      const key = pullKey(pull);
      if (!linked.has(key)) linked.set(key, { pull, at: "" });
    }
  }
  const byKey = new Map(listed.map((pull) => [pullKey(pull), pull]));
  for (const [key, { pull }] of linked) {
    if (!byKey.has(key)) byKey.set(key, pull);
  }
  return [...byKey.values()].filter((pull) => pull.state === undefined || pull.state === "open");
}

function targetKey(target: Target) {
  return JSON.stringify(target);
}

function batchKey({ environmentId, input }: Target) {
  return JSON.stringify([environmentId, input.projectIds]);
}

export function usePulseShipping(
  environments: ReadonlyArray<EnvironmentPresentation>,
  visible: boolean,
  offlineMachines: ReadonlyArray<Pick<EnvironmentPresentation, "environmentId">>,
) {
  const projects = useProjects();
  const threads = useThreadShells(visible);
  const invalidate = useAtomCommand(pullRequestEnvironment.invalidate, { reportFailure: false });
  const environmentIds = environments
    .filter((env) => env.connection.phase === "connected" && env.serverConfig !== null)
    .map((env) => env.environmentId);
  const [hostReads, setHostReads] = useState<ReadonlyMap<EnvironmentId, PullRequestHostRead>>(
    () => new Map(),
  );
  const first = pullRequestProjectQueries(projects, environmentIds, hostReads).map(
    ({ environmentId, projectIds }): Target => ({
      environmentId,
      input: { ...FIRST_PAGE, ...(projectIds === undefined ? {} : { projectIds }) },
    }),
  );
  const scope = JSON.stringify(first);
  const [pagination, setPagination] = useState<{ scope: string; targets: ReadonlyArray<Target> }>({
    scope,
    targets: [],
  });
  if (pagination.scope !== scope) setPagination({ scope, targets: [] });
  const continuations = pagination.scope === scope ? pagination.targets : [];
  const targets = visible ? [...first, ...continuations] : [];
  const query = usePullRequestHostList(targets);
  if (visible) {
    const observedHosts = rememberPullRequestHosts(hostReads, query.observations);
    if (observedHosts !== hostReads) setHostReads(observedHosts);
  }

  const observed = query.targetObservations.map(([, answer, at, target]) => ({
    target,
    answer,
    at,
  }));
  const failed = new Set(query.failed.map(targetKey));
  const existing = new Set(targets.map(targetKey));
  const latest = new Map(
    observed.map((observation) => [batchKey(observation.target), observation]),
  );
  const next: Target[] = [];
  const retry: Target[] = [];
  const continuationKeys = new Set(continuations.map(targetKey));
  let truncated = false;
  for (const { target, answer } of latest.values()) {
    if (!answer.truncated || failed.has(targetKey(target))) continue;
    const limit = target.input.limit ?? FIRST_PAGE.limit;
    const nextTarget = {
      ...target,
      input: {
        ...target.input,
        ...(Object.keys(answer.nextCursors).length > 0
          ? { cursors: answer.nextCursors }
          : { limit: Math.min(limit + FIRST_PAGE.limit, MAX_PAGE_SIZE), cursors: undefined }),
      },
    };
    if (!existing.has(targetKey(nextTarget))) next.push(nextTarget);
    else if (answer.errors.length > 0) retry.push(nextTarget);
    else truncated = true;
  }
  for (const target of continuations) {
    if (failed.has(targetKey(target))) retry.push(target);
  }

  const issues = new Set<string>();
  const readable = new Set<string>();
  const repositoryKey = (project: (typeof projects)[number]) =>
    project.repositoryIdentity?.canonicalKey?.toLowerCase() ??
    JSON.stringify([project.environmentId, project.id]);
  const byEnvironment = new Map<EnvironmentId, (typeof projects)[number][]>();
  for (const project of projects) {
    const group = byEnvironment.get(project.environmentId) ?? [];
    group.push(project);
    byEnvironment.set(project.environmentId, group);
  }
  for (const { target, answer } of observed) {
    if (failed.has(targetKey(target))) continue;
    const errors = new Set(answer.errors.map(({ projectId }) => projectId));
    const unreadable = new Set(
      answer.providers
        .filter((provider) => !provider.configured)
        .flatMap((provider) => provider.projectIds ?? []),
    );
    for (const project of byEnvironment.get(target.environmentId) ?? []) {
      if (
        (target.input.projectIds === undefined || target.input.projectIds.includes(project.id)) &&
        !errors.has(project.id) &&
        !unreadable.has(project.id) &&
        answer.providers.some((provider) => provider.configured)
      )
        readable.add(repositoryKey(project));
    }
  }
  const missing = (environmentId: EnvironmentId, projectId?: ProjectId) =>
    (byEnvironment.get(environmentId) ?? []).some(
      (project) =>
        (projectId === undefined || project.id === projectId) &&
        !readable.has(repositoryKey(project)),
    );
  for (const target of query.failed) {
    if (!missing(target.environmentId)) continue;
    const details = observed.find((item) => targetKey(item.target) === targetKey(target))?.answer
      .errors;
    if (!details?.length) issues.add(query.error?.message ?? "Could not load pull requests");
  }
  for (const { target, answer } of observed) {
    for (const error of answer.errors) {
      if (
        missing(target.environmentId, error.projectId) ||
        continuationKeys.has(targetKey(target))
      ) {
        issues.add(error.message);
      }
    }
    for (const provider of answer.providers) {
      if (
        !provider.configured &&
        provider.detail &&
        (provider.projectIds?.some((id) => missing(target.environmentId, id)) ??
          missing(target.environmentId))
      ) {
        issues.add(provider.detail);
      }
    }
  }
  if (offlineMachines.some((env) => missing(env.environmentId))) {
    issues.add("Some pull request repositories are on offline machines");
  }
  if (truncated) issues.add("More open pull requests exist than can be shown");

  const successfulAt = observed.reduce(
    (latestAt, { target, answer, at }) =>
      !failed.has(targetKey(target)) &&
      answer.errors.length === 0 &&
      answer.providers.every((provider) => provider.configured)
        ? Math.max(latestAt, at)
        : latestAt,
    0,
  );
  const [lastSuccess, setLastSuccess] = useState(0);
  if (successfulAt > lastSuccess) setLastSuccess(successfulAt);
  const entries = shippingEntries(query.data?.entries ?? [], threads);
  const configured = query.data?.providers.some((provider) => provider.configured) ?? false;
  const incomplete = issues.size > 0;
  return {
    status: query.isPending ? "Loading…" : incomplete ? "Unavailable" : "Not connected",
    entries,
    available: entries.length > 0 || configured,
    incomplete,
    issues: [...issues],
    updatedAt: lastSuccess > 0 ? new Date(lastSuccess).toISOString() : null,
    pending: query.isPending,
    more: truncated || next.length > 0 || retry.length > 0,
    canLoadMore: next.length > 0 || retry.length > 0,
    refresh: async () => {
      await Promise.all(
        [...new Set(first.map(({ environmentId }) => environmentId))].map((environmentId) =>
          invalidate({ environmentId, input: {} }),
        ),
      );
      setPagination({ scope, targets: [] });
      setHostReads(resetPullRequestHosts);
      query.refresh(first);
    },
    loadMore: () => {
      if (retry.length > 0) query.refresh(retry);
      else setPagination({ scope, targets: [...continuations, ...next] });
    },
  };
}

export function PulseShipping({ shipping }: { shipping: ReturnType<typeof usePulseShipping> }) {
  return (
    <>
      {shipping.entries.map((pull) => (
        <Link
          className={styles["pulse-row"]}
          key={pullKey(pull)}
          to="/pull-requests"
          search={{
            state: "open",
            involvement: "all",
            repository: pull.repository,
            number: pull.number,
            selectedHost: pull.host,
            selectedUrl: pull.url,
            selectedProjectId: pull.projectId,
            selectedEnvironmentId: pull.environmentId,
          }}
        >
          <div className={styles["pulse-row-title"]}>
            <span>{pull.title}</span>
            <small>
              {pull.repository} #{pull.number}
            </small>
          </div>
          {pull.checksState === "failing" && (
            <small className={styles["pulse-warning"]}>Checks failing</small>
          )}
          <ArrowUpRightIcon aria-hidden />
        </Link>
      ))}
      {shipping.pending ? (
        <p role="status" className={styles["pulse-empty"]}>
          Loading pull requests…
        </p>
      ) : !shipping.available && !shipping.incomplete ? (
        <p className={styles["pulse-empty"]}>{shipping.status}</p>
      ) : shipping.available && shipping.entries.length === 0 && !shipping.incomplete ? (
        <p className={styles["pulse-empty"]}>No open pull requests</p>
      ) : null}
      {shipping.issues.map((issue) => (
        <p key={issue} className={styles["pulse-empty"]}>
          {issue}
        </p>
      ))}
      {shipping.canLoadMore && (
        <div className={styles["pulse-row"]}>
          <Button
            variant="outline"
            size="sm"
            onClick={shipping.loadMore}
            disabled={shipping.pending}
          >
            Load more
          </Button>
        </div>
      )}
    </>
  );
}
