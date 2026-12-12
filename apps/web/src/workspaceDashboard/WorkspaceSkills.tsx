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
import { ListMenu } from "./ListMenu";
import { byName } from "./sidebarLists";
import {
  arrangeSkills,
  scanAnswer,
  skillPlan,
  skillsView,
  type SkillAnswer,
  type SkillRoster,
  type SkillSource,
} from "./skillsList";
import { listPrefs, useListPrefs } from "./workspaceSync";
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
    const sources = JSON.parse(key) as SkillSource[];
    // The same key lists the same sources, so a previous answer sits at its source's index.
    const previous = Option.getOrUndefined(get.self<SkillAnswer[]>());
    const asking = (index: number) => {
      const result = previous?.[index]?.result;
      return result === undefined || result._tag === "Initial" || result.waiting;
    };
    const left = new Map<EnvironmentId, number>();
    const answers: SkillAnswer[] = [];
    // Questions still out count first, so a later refresh cannot crowd them out.
    for (const index of sources.map((_, at) => at).toSorted((a, b) => +asking(b) - +asking(a))) {
      const source = sources[index]!;
      const { environmentId } = source;
      const free = left.get(environmentId) ?? SCANS_PER_MACHINE;
      const answer = (result: SkillAnswer["result"], busy: boolean) => {
        if (busy) left.set(environmentId, free - 1);
        answers[index] = { environmentId, result };
      };
      if (free === 0) {
        answer(previous?.[index]?.result ?? AsyncResult.initial(), false);
        continue;
      }
      if (source.kind === "scan") {
        const result = scanAnswer(
          source,
          get(serverEnvironment.providersValueAtom(environmentId))?.find(
            (provider) => provider.instanceId === source.instanceId,
          ),
          get(folderScan(source)),
          get(serverEnvironment.settingsValueAtom(environmentId))?.disabledSkills ?? [],
        );
        answer(result, result._tag === "Initial");
        continue;
      }
      // A settings or skill change refreshes the lists; reading them again asks within the cap.
      get(serverEnvironment.settingsValueAtom(environmentId));
      get(serverEnvironment.providersValueAtom(environmentId));
      const list = serverEnvironment.toolsList({ environmentId, input: source.input });
      // Read once, a settled list stays unmounted, so the next refresh cannot ask it uncounted.
      const once = get.once(list);
      const busy = once._tag === "Initial" || once.waiting;
      answer(busy ? get(list) : once, busy);
    }
    return answers;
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
  const { sorts, filters } = useListPrefs();
  const agents = [...new Set(skills.flatMap((skill) => skill.agents))].toSorted(byName);
  // An agent no machine offers now shows every skill rather than none.
  const filter = agents.includes(filters.skills.status)
    ? filters.skills
    : { ...filters.skills, status: "all" };
  const shown = arrangeSkills(skills, sorts.skills, filter);
  const empty =
    loading || failed
      ? null
      : skills.length === 0
        ? "No skills found"
        : shown.length === 0
          ? "No matching skills"
          : null;
  return (
    <DashboardPage title="Skills">
      <div data-spaces="">
        <div data-space-title="">
          <h1>Skills</h1>
          <ListMenu
            list="Skills"
            filter={filter}
            onFilter={(next) => listPrefs.filter("skills", next)}
            statuses={[["all", "All"], ...agents.map((agent) => [agent, agent] as const)]}
            sorts={[{ list: "skills", label: "Sort" }]}
          />
        </div>
        {loading ? (
          <p role="status" className="text-muted-foreground">
            Loading skills
          </p>
        ) : null}
        {failed ? (
          <p role="alert" className="text-muted-foreground">
            {skills.length === 0 && !loading
              ? "Couldn’t load skills"
              : "Some skills couldn’t be loaded"}
          </p>
        ) : null}
        {empty ? (
          <p role="status" className="text-muted-foreground">
            {empty}
          </p>
        ) : null}
        <ul data-space-rows="" data-skill-rows="">
          {shown.map((skill) => (
            <li key={skill.name}>
              <span className="grid min-w-0 px-2 py-2">
                <strong>
                  {skill.name}
                  {agents.length > 1 ? <small>{skill.agents.join(", ")}</small> : null}
                </strong>
                {skill.description ? <small>{skill.description}</small> : null}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </DashboardPage>
  );
}
