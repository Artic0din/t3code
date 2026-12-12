/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { useAtomValue } from "@effect/atom-react";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type AgentToolsList } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useSyncExternalStore } from "react";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useProjects, useServerConfigs } from "../state/entities";
import { useEnvironmentProviders } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { allReachableShellsLiveAtom, environmentShell } from "../state/shell";
import { ListMenu } from "./ListMenu";
import { createSkillQueue } from "./skillQueue";
import {
  arrangeSkills,
  byAgent,
  scanAnswer,
  skillFilterFor,
  skillPlan,
  skillsView,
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

const listTools = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "workspace:skills:tools-list",
  tag: WS_METHODS.toolsList,
});

// A Space's `tools.list` scans its folder once per agent, so a machine works on two at a time.
const skillQueue = createSkillQueue<AgentToolsList>({
  cap: 2,
  staleMs: 5 * 60_000,
  machineOf: (key) => (JSON.parse(key) as SkillSource).environmentId,
  now: () => Date.now(),
  async ask(key) {
    const source = JSON.parse(key) as SkillSource;
    const { environmentId } = source;
    if (source.kind === "list") {
      return runAtomCommand(
        appAtomRegistry,
        listTools,
        { environmentId, input: source.input },
        { reportFailure: false },
      );
    }
    const scanned = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.refreshProviders,
      { environmentId, input: { instanceId: source.instanceId, cwd: source.cwd } },
      { reportFailure: false },
    );
    if (scanned._tag === "Failure") return AsyncResult.failure(scanned.cause);
    return scanAnswer(
      source,
      scanned.value.providers.find((provider) => provider.instanceId === source.instanceId),
      appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))?.disabledSkills ?? [],
    );
  },
});

// What `tools.list` answers from, per machine. Folder scans are left out: the page's own scans
// change them, and would ask every Space again.
const skillInputsAtom = Atom.make((get) =>
  [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))].flatMap((id) => {
    const settings = get(serverEnvironment.settingsValueAtom(id));
    const providers = get(serverEnvironment.providersValueAtom(id));
    if (settings === null || providers === null) return [];
    const inputs = JSON.stringify([
      settings.mcpServers,
      settings.disabledSkills,
      Object.values(settings.projectSettingsOverrides).map((override) => [
        override.mcpServers,
        override.disabledSkills,
      ]),
      providers.map(({ instanceId, enabled, skills }) => [instanceId, enabled, skills]),
    ]);
    return [[id, inputs] as const];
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
  const keys = plan.sources.map((source) => JSON.stringify(source));
  const keysKey = JSON.stringify(keys);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The queue outlives the page and asks the machines; it learns which Spaces the page shows only from here.
  useEffect(() => skillQueue.plan(JSON.parse(keysKey) as string[]), [keysKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Leaving the page drops the questions still waiting; ones already asked count until they answer.
  useEffect(() => () => skillQueue.plan([]), []);
  const inputs = useAtomValue(skillInputsAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A settings or skill change on a machine asks its Spaces again, through the queue's cap.
  useEffect(() => {
    for (const [id, value] of inputs) skillQueue.signal(id, value);
  }, [inputs]);
  const queued = useSyncExternalStore(skillQueue.subscribe, skillQueue.read);
  const { skills, loading, failed } = skillsView(
    plan.sources.map((source, index) => {
      const result = queued.answers.get(keys[index]!) ?? AsyncResult.initial();
      return {
        environmentId: source.environmentId,
        result: queued.busy.has(keys[index]!) ? AsyncResult.waiting(result) : result,
      };
    }),
    providersByEnvironment,
    plan,
  );
  const { sorts, filters } = useListPrefs();
  const agents = [
    ...new Map(skills.flatMap((skill) => skill.agents).map((agent) => [agent.key, agent])).values(),
  ].toSorted(byAgent);
  const filter = skillFilterFor(filters.skills, agents);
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
            statuses={[["all", "All"], ...agents.map(({ key, label }) => [key, label] as const)]}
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
                  {agents.length > 1 ? (
                    <small>{skill.agents.map(({ label }) => label).join(", ")}</small>
                  ) : null}
                </strong>
                {skill.description ? (
                  <small data-skill-description="">{skill.description}</small>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </DashboardPage>
  );
}
