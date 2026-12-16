/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type {
  EnvironmentId,
  ProjectId,
  PullRequestChecksState,
  PullRequestListInput,
  PullRequestState,
} from "@t3tools/contracts";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import { Atom } from "effect/reactivity";
import { ArrowUpRightIcon } from "lucide-react";
import { useState } from "react";

import {
  pullRequestProjectQueries,
  rememberPullRequestHosts,
  resetPullRequestHosts,
  type PullRequestHostRead,
} from "../components/pullRequest/pullRequestProjectAssignment.logic";
import { useProjects } from "../state/entities";
import type { EnvironmentPresentation } from "../state/environments";
import {
  pullRequestEnvironment,
  usePullRequestHostList,
  type EnvironmentQueryTarget,
} from "../state/pullRequests";
import { environmentThreadShells } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import styles from "./pulse.module.css";

const OPEN_PULL_REQUESTS = { state: "open", involvement: "all" } as const;
const EMPTY_THREAD_SHELLS_ATOM = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]);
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
  threads: ReadonlyArray<EnvironmentThreadShell>,
  completeRepositories: ReadonlySet<string>,
) {
  const linked = new Map<string, { pull: ShippingPull; at: string }>();
  for (const thread of threads) {
    if (completeRepositories.has(JSON.stringify([thread.environmentId, thread.projectId])))
      continue;
    for (const link of visibleThreadPullRequests(thread.pullRequests)) {
      if (completeRepositories.has(`${link.host}/${link.repository}`.toLowerCase())) continue;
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
  }
  const byKey = new Map(listed.map((pull) => [pullKey(pull), pull]));
  for (const [key, { pull }] of linked) {
    if (!byKey.has(key)) byKey.set(key, pull);
  }
  return [...byKey.values()].filter((pull) => pull.state === "open");
}

function includesProject(target: Target, environmentId: EnvironmentId, projectId: ProjectId) {
  return (
    target.environmentId === environmentId && (target.input.projectIds?.includes(projectId) ?? true)
  );
}

export function usePulseShipping(
  environments: ReadonlyArray<EnvironmentPresentation>,
  visible: boolean,
  unavailableMachines: ReadonlyArray<Pick<EnvironmentPresentation, "environmentId">>,
) {
  const projects = useProjects();
  const threads = useAtomValue(
    visible ? environmentThreadShells.threadShellsAtom : EMPTY_THREAD_SHELLS_ATOM,
  );
  const invalidate = useAtomCommand(pullRequestEnvironment.invalidate, { reportFailure: false });
  const environmentIds = environments
    .filter((env) => env.connection.phase === "connected" && env.serverConfig !== null)
    .map((env) => env.environmentId);
  const [hostReads, setHostReads] = useState<ReadonlyMap<EnvironmentId, PullRequestHostRead>>(
    () => new Map(),
  );
  const targets = visible
    ? pullRequestProjectQueries(projects, environmentIds, hostReads).map(
        ({ environmentId, projectIds }): Target => ({
          environmentId,
          input: {
            ...OPEN_PULL_REQUESTS,
            limit: 500,
            ...(projectIds === undefined ? {} : { projectIds }),
          },
        }),
      )
    : [];
  const query = usePullRequestHostList(targets);
  if (visible) {
    const observedHosts = rememberPullRequestHosts(hostReads, query.observations);
    if (observedHosts !== hostReads) setHostReads(observedHosts);
  }

  const issues = new Set<string>();
  const readable = new Set<string>();
  const completeRepositories = new Set<string>();
  const repositoryKey = (project: (typeof projects)[number]) =>
    project.repositoryIdentity?.canonicalKey?.toLowerCase() ??
    JSON.stringify([project.environmentId, project.id]);
  const byEnvironment = new Map<EnvironmentId, (typeof projects)[number][]>();
  for (const project of projects) {
    const group = byEnvironment.get(project.environmentId) ?? [];
    group.push(project);
    byEnvironment.set(project.environmentId, group);
  }
  for (const [environmentId, answer] of query.observations) {
    const singleTarget =
      targets.filter((target) => target.environmentId === environmentId).length === 1;
    const errors = new Set(answer.errors.map(({ projectId }) => projectId));
    const configured = answer.providers.filter((provider) => provider.configured);
    const unavailable = answer.providers.filter((provider) => !provider.configured);
    for (const project of byEnvironment.get(environmentId) ?? []) {
      const matches = (target: Target) => includesProject(target, environmentId, project.id);
      if (
        targets.some(matches) &&
        !query.failed.some(matches) &&
        !errors.has(project.id) &&
        !unavailable.some((provider) => provider.projectIds?.includes(project.id)) &&
        configured.some((provider) => provider.projectIds?.includes(project.id) ?? true)
      ) {
        const key = repositoryKey(project);
        readable.add(key);
        const repositoryHost = project.repositoryIdentity?.canonicalKey
          ?.split("/", 1)[0]
          ?.toLowerCase();
        if (
          !answer.truncated &&
          configured.some(
            ({ host, projectIds }) =>
              projectIds?.includes(project.id) ??
              (singleTarget &&
                (repositoryHost === undefined || host.toLowerCase() === repositoryHost)),
          )
        ) {
          completeRepositories.add(key);
        }
      }
    }
  }
  const missing = (environmentId: EnvironmentId, projectId?: ProjectId) =>
    (byEnvironment.get(environmentId) ?? []).some(
      (project) =>
        (projectId === undefined || project.id === projectId) &&
        !readable.has(repositoryKey(project)),
    );
  for (const target of query.failed) {
    const { environmentId } = target;
    const details = query.observations.flatMap(([source, answer]) =>
      source === environmentId ? answer.errors : [],
    );
    if (
      (byEnvironment.get(environmentId) ?? []).some(
        ({ id }) =>
          includesProject(target, environmentId, id) &&
          missing(environmentId, id) &&
          !details.some(({ projectId }) => projectId === id),
      )
    ) {
      issues.add(
        (query.error?.environmentId === environmentId ? query.error.message : null) ??
          "Could not load pull requests",
      );
    }
  }
  for (const [environmentId, answer] of query.observations) {
    for (const error of answer.errors) {
      if (missing(environmentId, error.projectId)) issues.add(error.message);
    }
    for (const provider of answer.providers) {
      if (
        !provider.configured &&
        provider.detail &&
        (provider.projectIds?.some((id) => missing(environmentId, id)) ?? missing(environmentId))
      ) {
        issues.add(provider.detail);
      }
    }
  }
  if (unavailableMachines.some((env) => missing(env.environmentId))) {
    issues.add("Some pull request repositories are on offline machines");
  }

  const successfulAt = query.observations.reduce(
    (latestAt, [, answer, at]) =>
      answer.errors.length === 0 && answer.providers.every((provider) => provider.configured)
        ? Math.max(latestAt, at)
        : latestAt,
    0,
  );
  const [lastSuccess, setLastSuccess] = useState(0);
  if (successfulAt > lastSuccess) setLastSuccess(successfulAt);
  const entries = shippingEntries(query.data?.entries ?? [], threads, completeRepositories);
  const configured = query.data?.providers.some((provider) => provider.configured) ?? false;
  const truncated =
    query.data?.truncated === true || query.observations.some(([, answer]) => answer.truncated);
  const incomplete = truncated || issues.size > 0;
  return {
    status: query.isPending ? "Loading…" : incomplete ? "Unavailable" : "Not connected",
    entries,
    available: entries.length > 0 || configured,
    incomplete,
    issues: [...issues],
    updatedAt: lastSuccess > 0 ? new Date(lastSuccess).toISOString() : null,
    pending: query.isPending,
    truncated,
    refresh: async () => {
      await Promise.all(
        [...new Set(targets.map(({ environmentId }) => environmentId))].map((environmentId) =>
          invalidate({ environmentId, input: {} }),
        ),
      );
      setHostReads(resetPullRequestHosts);
      query.refresh(targets);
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
      {shipping.truncated && (
        <p className={styles["pulse-empty"]}>
          This list is incomplete.{" "}
          <Link to="/pull-requests" search={OPEN_PULL_REQUESTS}>
            Open Pull Requests
          </Link>
        </p>
      )}
    </>
  );
}
