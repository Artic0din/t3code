/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { Link } from "@tanstack/react-router";
import type { EnvironmentId, PullRequestListInput } from "@t3tools/contracts";
import { ArrowUpRightIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../components/ui/button";
import { usePullRequestHostList, type EnvironmentQueryTarget } from "../state/pullRequests";
import styles from "./pulse.module.css";

const FIRST_PAGE = { state: "open", involvement: "all", limit: 30 } as const;
const MAX_PAGE_SIZE = 500;

export function usePulseShipping(
  environmentIds: ReadonlyArray<EnvironmentId>,
  hasOfflineEnvironment: boolean,
) {
  const scope = JSON.stringify(environmentIds);
  const [pagination, setPagination] = useState<{
    scope: string;
    targets: ReadonlyArray<EnvironmentQueryTarget<PullRequestListInput>>;
  }>({ scope, targets: [] });
  if (pagination.scope !== scope) setPagination({ scope, targets: [] });

  const first = environmentIds.map((environmentId) => ({ environmentId, input: FIRST_PAGE }));
  const continuations = pagination.scope === scope ? pagination.targets : [];
  const targets: ReadonlyArray<EnvironmentQueryTarget<PullRequestListInput>> = [
    ...first,
    ...continuations,
  ];
  const query = usePullRequestHostList(targets);
  const latest = new Map(
    query.observations.map(([environmentId, answer]) => [environmentId, answer]),
  );
  const latestInputs = new Map(targets.map(({ environmentId, input }) => [environmentId, input]));
  const existing = new Set(targets.map((target) => JSON.stringify(target)));
  const next = [...latest].flatMap(([environmentId, answer]) => {
    const limit = latestInputs.get(environmentId)?.limit ?? FIRST_PAGE.limit;
    const input: PullRequestListInput =
      Object.keys(answer.nextCursors).length > 0
        ? { ...FIRST_PAGE, limit, cursors: answer.nextCursors }
        : { ...FIRST_PAGE, limit: Math.min(limit + FIRST_PAGE.limit, MAX_PAGE_SIZE) };
    const target = { environmentId, input };
    return answer.truncated && !existing.has(JSON.stringify(target)) ? [target] : [];
  });
  const entries = query.data?.entries.filter((entry) => entry.state === "open") ?? [];
  const incomplete =
    hasOfflineEnvironment || query.error !== null || (query.data?.errors.length ?? 0) > 0;
  const configured = query.data?.providers.some((provider) => provider.configured) ?? false;
  const available = entries.length > 0 || (configured && !incomplete);
  return {
    status: query.isPending ? "Loading…" : incomplete ? "Offline" : "Not connected",
    entries,
    available,
    incomplete,
    pending: query.isPending,
    more: next.length > 0,
    refresh: () => {
      setPagination({ scope, targets: [] });
      query.refresh(first);
    },
    loadMore: () => setPagination({ scope, targets: [...continuations, ...next] }),
  };
}

export function PulseShipping({ shipping }: { shipping: ReturnType<typeof usePulseShipping> }) {
  return (
    <>
      {shipping.entries.map((pull) => (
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
            selectedProjectId: pull.projectId,
            selectedEnvironmentId: pull.environmentId,
          }}
        >
          <div className={styles["pulse-row-title"]}>
            {pull.title}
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
      ) : !shipping.available ? (
        <p className={styles["pulse-empty"]}>{shipping.status}</p>
      ) : shipping.entries.length === 0 ? (
        <p className={styles["pulse-empty"]}>No open pull requests</p>
      ) : null}
      {shipping.incomplete && shipping.available && (
        <p className={styles["pulse-empty"]}>Some pull request sources are offline</p>
      )}
      {shipping.more && (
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
