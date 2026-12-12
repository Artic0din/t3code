/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { useAtomValue } from "@effect/atom-react";
import { createProviderWorkspaceSnapshotRefreshAtomFamily } from "@t3tools/client-runtime/providerSkills";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { useProjects, useServerConfigs } from "../state/entities";
import { useEnvironmentProviders } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { allReachableShellsLiveAtom, environmentShell } from "../state/shell";
import {
  scanAnswer,
  skillPlan,
  skillsView,
  type SkillAnswer,
  type SkillRoster,
  type SkillSource,
} from "./skillsList";
import { DashboardPage } from "./WorkspaceSpaceLayout";

const rosterAtom = Atom.make((get): SkillRoster => ({
  settled: get(allReachableShellsLiveAtom),
  live: new Map(
    [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))].map((id) => {
      const shell = get(environmentShell.stateValueAtom(id));
      return [id, shell.status === "live" && Option.isSome(shell.snapshot)];
    }),
  ),
}));

// The composer's folder scan; the scanned skills land in the machine's providers.
const folderScan = createProviderWorkspaceSnapshotRefreshAtomFamily({
  providers: serverEnvironment.providersValueAtom,
  refreshProviders: serverEnvironment.refreshProviders,
});

// A Space's `tools.list` scans its folder once per agent, so a machine works on two at a time.
const SCANS_PER_MACHINE = 2;

// Keyed by the sources' JSON, so the same set of Spaces reads the same atom.
const skillAnswersAtom = Atom.family((key: string) =>
  Atom.make((get): SkillAnswer[] => {
    const inFlight = new Map<EnvironmentId, number>();
    return (JSON.parse(key) as SkillSource[]).map((source) => {
      const { environmentId } = source;
      const busy = inFlight.get(environmentId) ?? 0;
      // An unread source sends nothing. Once read, a settled answer comes from the client cache.
      if (busy >= SCANS_PER_MACHINE) return { environmentId, result: AsyncResult.initial() };
      const result =
        source.kind === "list"
          ? get(serverEnvironment.toolsList({ environmentId, input: source.input }))
          : scanAnswer(
              source,
              get(serverEnvironment.providersValueAtom(environmentId))?.find(
                (provider) => provider.instanceId === source.instanceId,
              ),
              get(folderScan(source)),
              get(serverEnvironment.settingsValueAtom(environmentId))?.disabledSkills ?? [],
            );
      if (result._tag === "Initial") inFlight.set(environmentId, busy + 1);
      return { environmentId, result };
    });
  }),
);

export function WorkspaceSkills() {
  const providersByEnvironment = useEnvironmentProviders();
  const plan = skillPlan(
    useAtomValue(rosterAtom),
    useProjects(),
    providersByEnvironment,
    useServerConfigs(),
  );
  const { skills, loading, failed } = skillsView(
    useAtomValue(skillAnswersAtom(JSON.stringify(plan.sources))),
    providersByEnvironment,
    plan,
  );
  const waiting = skills.length === 0 && loading;
  const notice = waiting
    ? "Loading skills"
    : failed
      ? skills.length === 0
        ? "Couldn’t load skills"
        : "Some skills couldn’t be loaded"
      : skills.length > 0
        ? null
        : "No skills found";
  return (
    <DashboardPage title="Skills">
      <div data-spaces="">
        <h1>Skills</h1>
        {notice ? (
          <p role={failed && !waiting ? "alert" : "status"} className="text-muted-foreground">
            {notice}
          </p>
        ) : null}
        <ul data-space-rows="">
          {skills.map((skill) => (
            <li key={skill.name}>
              <span className="grid min-w-0 px-2 py-2">
                <strong>{skill.name}</strong>
                {skill.description ? <small>{skill.description}</small> : null}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </DashboardPage>
  );
}
