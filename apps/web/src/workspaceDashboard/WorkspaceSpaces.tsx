import { part, plural, useGT } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { parseThreadKey, projectKey } from "@t3tools/client-runtime/state/entities";
import { unloadedOlderSettledCount } from "@t3tools/client-runtime/state/threads";
import { Link } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { ActivityIcon, ChevronDownIcon, ChevronRightIcon, ChevronUpIcon } from "lucide-react";
import { useState } from "react";

import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { readLocalStorageValue, useLocalStorage } from "../hooks/useLocalStorage";
import { useServerConfigs } from "../state/entities";
import { liveShellEnvironmentIdsAtom } from "../state/shell";
import { environmentThreadShells, olderSettledThreads } from "../state/threads";
import { useEnvironment, useEnvironments } from "../state/environments";
import { CompactTime } from "./CompactTime";
import { requestKey, type Space } from "./model";
import { useNeedsMe } from "./useNeedsMe";
import { useSpaceMenu } from "./useSpaceMenu";
import { useWorkspace } from "./useWorkspace";
import { SpaceMark, MachineMark } from "./WorkspaceRows";
import { DashboardPage, WorkspaceSearch } from "./WorkspaceSpaceLayout";

const columns = ["Space", "Activity", "PRs", "Machine", "Recent"] as const;
const scopes = ["All", "Needs me", "Running"] as const;
const preferences = Schema.Struct({
  scope: Schema.Literals(scopes),
  column: Schema.Literals(columns),
  ascending: Schema.Boolean,
});

const defaultPreferences: typeof preferences.Type = {
  scope: "All",
  column: "Recent",
  ascending: false,
};

const preferencesKey = "t3code:workspace-spaces:v1";
const readPreferences = () =>
  readLocalStorageValue(preferencesKey, defaultPreferences, preferences);

// Keep hidden chats out of the rows and counts. Only their owning projects need a warning.
const filteredProjectsAtom = Atom.make((get) => {
  const projects = new Set<string>();
  for (const key of get(environmentThreadShells.hiddenThreadKeysAtom)) {
    const thread = get(environmentThreadShells.quietThreadShellAtom(parseThreadKey(key)));
    if (thread) projects.add(projectKey(scopeProjectRef(thread.environmentId, thread.projectId)));
  }
  return projects;
});

export function WorkspaceSpaces() {
  const gt = useGT();
  const scopeLabels = { All: gt`All`, "Needs me": gt`Needs me`, Running: gt`Running` };
  const columnLabels = {
    Space: gt`Space`,
    Activity: gt`Activity`,
    PRs: gt`PRs`,
    Machine: gt`Machine`,
    Recent: gt`Recent`,
  };
  const { workspace, bootstrapped } = useWorkspace();
  const { environments } = useEnvironments();
  const { decisions, requests, complete } = useNeedsMe(workspace);
  const [query, setQuery] = useState("");
  const [stored, save] = useLocalStorage(preferencesKey, defaultPreferences, preferences);
  const [unsaved, setUnsaved] = useState<Partial<typeof preferences.Type>>({});
  const { scope, column: sortColumn, ascending } = { ...stored, ...unsaved };
  function setPreferences(change: Partial<typeof preferences.Type>) {
    // Preserve other windows’ edits and retry any local changes that did not fit last time.
    const pending = { ...unsaved, ...change };
    save((latest) => ({ ...latest, ...pending }));
    const saved = readPreferences();
    const persisted = Record.keys(saved).every(
      (key) => !(key in pending) || saved[key] === pending[key],
    );
    setUnsaved(persisted ? {} : pending);
  }
  const partial = bootstrapped && scope === "Needs me" && !complete;
  const live = useAtomValue(liveShellEnvironmentIdsAtom);
  const configs = useServerConfigs();
  const filteredProjects = useAtomValue(filteredProjectsAtom);
  // Only read counts already on the machine. Opening a Space loads its history.
  const shelf = useAtomValue(
    olderSettledThreads.shelfAtom(
      [...live].map((environmentId) => ({ scope: { environmentId, projectIds: null }, pages: 0 })),
    ),
  );
  const machines = new Map(environments.map((env) => [env.environmentId, env.label]));
  const waitingKeys = new Set(requests.waiting.map(requestKey));
  const open = new Map<Space, number>();
  for (const { space, card } of decisions) {
    if (card.status === "open") open.set(space, (open.get(space) ?? 0) + 1);
  }
  const search = query.toLowerCase().trim();
  const rows = workspace.spaces
    .map((space) => ({
      space,
      machine: machines.get(space.latestMachine) ?? "",
      incompletePRs:
        space.copies.some(
          ({ environmentId, id }) =>
            !live.has(environmentId) ||
            filteredProjects.has(projectKey(scopeProjectRef(environmentId, id))),
        ) ||
        // Servers can omit idle children of any chat, independently of older settled chats.
        space.threads.some(
          ({ ref }) =>
            !live.has(ref.environmentId) || configs.get(ref.environmentId)?.shellThreadFamilies,
        ) ||
        unloadedOlderSettledCount({
          scopes: space.copies.map(({ environmentId, id }) => ({
            environmentId,
            projectIds: [id],
          })),
          olderSettled: (id) => shelf.get(id)?.older ?? null,
          threads: space.threads.map((row) => row.thread),
        }) > 0,
      waiting:
        (open.get(space) ?? 0) +
        space.waiting.filter((item) => waitingKeys.has(requestKey(item))).length,
    }))
    .filter(
      ({ space }) =>
        !search ||
        [
          space.project.title,
          space.lead?.thread.title,
          ...space.copies.map((copy) => machines.get(copy.environmentId)),
        ].some((text) => text?.toLowerCase().includes(search)),
    );
  const groups = {
    All: rows,
    "Needs me": rows.filter((row) => row.waiting > 0),
    Running: rows.filter((row) => row.space.workingCount > 0),
  };
  const shown = groups[scope].toSorted((a, b) => {
    if (sortColumn === "PRs" && a.incompletePRs !== b.incompletePRs)
      return a.incompletePRs ? 1 : -1;
    const by = {
      Space: () => a.space.project.title.localeCompare(b.space.project.title),
      Activity: () =>
        (scope === "Running" ? 0 : a.waiting - b.waiting) ||
        a.space.workingCount - b.space.workingCount,
      PRs: () => a.space.openPullRequests.length - b.space.openPullRequests.length,
      Machine: () => a.machine.localeCompare(b.machine),
      Recent: () => a.space.updatedAt.localeCompare(b.space.updatedAt),
    };
    return by[sortColumn]() * (ascending ? 1 : -1);
  });
  const machineCount = new Set(
    shown.flatMap(({ space }) => space.copies.map((copy) => copy.environmentId)),
  ).size;
  return (
    <DashboardPage title={gt`Spaces`}>
      <div data-spaces="">
        <div data-space-title="">
          <h1>{gt`Spaces`}</h1>
          <div className="w-60 max-w-full">
            <WorkspaceSearch label={gt`Search spaces`} value={query} onChange={setQuery} />
          </div>
        </div>
        <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
          <div data-space-tabs="" role="group" aria-label={gt`Filter spaces`}>
            {scopes.map((label) => (
              <button
                key={label}
                type="button"
                aria-pressed={scope === label}
                onClick={() => setPreferences({ scope: label })}
              >
                {scopeLabels[label]} <small>{groups[label].length}</small>
              </button>
            ))}
          </div>
          <span className="text-xs text-muted-foreground">
            {gt`${plural({ count: machineCount }, { one: part`${{ count: machineCount }} machine`, other: part`${{ count: machineCount }} machines` })}`}
          </span>
        </div>
        <div className="rounded-xl border bg-card">
          <div data-space-grid="" role="group" aria-label={gt`Sort spaces`}>
            {columns.map((column) => (
              <button
                type="button"
                key={column}
                aria-label={columnLabels[column]}
                aria-pressed={column === sortColumn}
                aria-description={
                  column === sortColumn ? (ascending ? gt`Ascending` : gt`Descending`) : undefined
                }
                onClick={() =>
                  setPreferences({
                    column,
                    ascending:
                      sortColumn === column
                        ? !ascending
                        : column === "Space" || column === "Machine",
                  })
                }
              >
                {column === "PRs" ? (
                  <SharedTooltipTrigger label={gt`Open PRs in loaded chats`} render={<span />}>
                    {columnLabels[column]}
                  </SharedTooltipTrigger>
                ) : (
                  columnLabels[column]
                )}
                {column === sortColumn ? (
                  ascending ? (
                    <ChevronUpIcon aria-hidden />
                  ) : (
                    <ChevronDownIcon aria-hidden />
                  )
                ) : null}
              </button>
            ))}
          </div>
          <ul>
            {shown.map(({ space, waiting, machine, incompletePRs }) => (
              <SpaceRow
                key={space.key}
                space={space}
                waiting={waiting}
                incompletePRs={incompletePRs}
                machineName={machine}
                running={scope === "Running"}
              />
            ))}
          </ul>
          {(partial || !shown.length) && (
            <p role="status" className="p-8 text-center text-sm text-muted-foreground">
              {partial
                ? gt`Some sources haven’t been checked yet.`
                : !bootstrapped
                  ? gt`Checking spaces…`
                  : !workspace.spaces.length
                    ? gt`No spaces`
                    : gt`No matching spaces`}
            </p>
          )}
        </div>
      </div>
    </DashboardPage>
  );
}

function SpaceRow({
  space,
  waiting,
  machineName,
  incompletePRs,
  running,
}: {
  readonly space: Space;
  readonly waiting: number;
  readonly machineName: string;
  readonly incompletePRs: boolean;
  readonly running: boolean;
}) {
  const gt = useGT();
  const machine = useEnvironment(space.latestMachine);
  const { menuProps } = useSpaceMenu(space);
  const prs = space.openPullRequests.length;
  return (
    <li {...menuProps} className="border-t border-(--dashboard-hairline)">
      <Link data-space-grid="" to="/spaces/$environmentId/$projectId" params={space.ref}>
        <span className="flex min-w-0 items-center gap-3">
          <span data-home-project-mark="">
            <SpaceMark project={space.project} />
          </span>
          <span className="grid min-w-0">
            <strong className="truncate text-sm font-medium text-foreground">
              {space.project.title}
            </strong>
            {space.lead && <small className="truncate text-xs">{space.lead.thread.title}</small>}
          </span>
        </span>
        <span className="flex items-center gap-1.5">
          {waiting && !running ? (
            <span className="flex items-center gap-1.5 text-(--workspace-blue)">
              <i data-home-attention-dot="" />
              {gt`${{ count: waiting }} waiting`}
            </span>
          ) : space.workingCount ? (
            <>
              <ActivityIcon aria-hidden />
              {gt`${{ count: space.workingCount }} running`}
            </>
          ) : (
            gt`Quiet`
          )}
        </span>
        {incompletePRs ? (
          <SharedTooltipTrigger label={gt`This count may exclude some chats.`} render={<span />}>
            {prs ? prs + "+" : "?"}
          </SharedTooltipTrigger>
        ) : (
          <span>{prs || "–"}</span>
        )}
        <span className="flex min-w-0 items-center gap-1.5">
          <span aria-hidden>
            <MachineMark machine={machine} />
          </span>
          <span className="truncate">{machineName || gt`Unknown`}</span>
        </span>
        <time dateTime={space.updatedAt}>
          <CompactTime timestamp={space.updatedAt} />
        </time>
        <ChevronRightIcon aria-hidden />
      </Link>
    </li>
  );
}
