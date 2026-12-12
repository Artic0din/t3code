/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { useAtomValue } from "@effect/atom-react";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AgentToolsList, WS_METHODS } from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { useEffect, useSyncExternalStore } from "react";

import { Button } from "../components/ui/button";
import { RefreshIcon } from "../components/ui/refresh-icon";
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
  folderAnswer,
  skillFilterFor,
  skillInputs,
  skillPlan,
  skillsView,
  type FolderReply,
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

const probeServer = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "workspace:skills:server-probe",
  tag: WS_METHODS.serverProbe,
});

// A Space's `tools.list` scans its folder once per agent, so a machine works on two at a time.
const skillQueue = createSkillQueue<AgentToolsList>({
  cap: 2,
  // Outlasts the server's 25 s Claude workspace probe so a slow start still lands.
  // shortcut: a T3CODE_CLAUDE_PROBE_TIMEOUT_MS override above 40 s outlasts this; raise it if one is set.
  timeoutMs: 40_000,
  // Folder skills change with no signal unless the agent reports a rescan, so an hour bounds it.
  maxAgeMs: 60 * 60_000,
  machineOf: (key) => (JSON.parse(key) as SkillSource).environmentId,
  cache: {
    storage: () => localStorage,
    name: "t3code:workspace-skills",
    version: 1,
    // Each Space's answer repeats its machine's skills; this leaves most of the app's storage free.
    budget: 1_000_000,
    decode: Schema.decodeUnknownOption(AgentToolsList),
  },
  async ask(key, fresh, deadline) {
    const source = JSON.parse(key) as SkillSource;
    const { environmentId } = source;
    // `tools.list` reuses a folder scan up to five minutes old, so Refresh scans a Space's folder
    // itself. A rescan drops the folder's other scans, so the answer is built from the replies.
    if (source.kind === "list" && !(fresh && source.cwd !== undefined)) {
      const listed = await runAtomCommand(
        appAtomRegistry,
        listTools,
        { environmentId, input: source.input },
        { reportFailure: false },
      );
      // Only skills show here, so the stored answer keeps only them.
      return AsyncResult.map(listed, ({ skills }) => ({ mcpServers: [], skills }));
    }
    // A scan's folder, or a Space's on Refresh.
    const cwd = source.cwd!;
    // Read before asking: each rescan drops the page's copies of the folder's other scans.
    const held = appAtomRegistry.get(serverEnvironment.providersValueAtom(environmentId)) ?? [];
    const agents =
      source.kind === "scan"
        ? [source.instanceId]
        : held.filter((provider) => provider.enabled).map((provider) => provider.instanceId);
    // The server's time before the rescans: a scan stamped earlier is one it already held, as a
    // failed rescan answers.
    const probed = fresh
      ? await runAtomCommand(
          appAtomRegistry,
          probeServer,
          { environmentId, input: {} },
          { reportFailure: false },
        )
      : undefined;
    if (probed?._tag === "Failure") return AsyncResult.failure(probed.cause);
    const replies: FolderReply[] = [];
    // One agent at a time, so a Space keeps to its one question.
    for (const instanceId of agents) {
      deadline.throwIfAborted();
      const scanned = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.refreshProviders,
        { environmentId, input: { instanceId, cwd, fresh } },
        { reportFailure: false },
      );
      if (scanned._tag === "Failure") return AsyncResult.failure(scanned.cause);
      replies.push({
        instanceId,
        held: held.find((provider) => provider.instanceId === instanceId),
        reply: scanned.value.providers.find((provider) => provider.instanceId === instanceId),
      });
    }
    const settings = appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId));
    const projectId = source.kind === "list" ? (source.input.projectId ?? null) : null;
    return folderAnswer(cwd, replies, {
      fresh,
      since: probed?._tag === "Success" ? probed.value.serverTime : undefined,
      disabledSkills:
        settings === null
          ? []
          : resolveProjectSettings(settings, projectId).settings.disabledSkills,
    });
  },
});

// What `tools.list` answers from, per machine.
const skillInputsAtom = Atom.make((get) =>
  [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))].flatMap((id) => {
    const settings = get(serverEnvironment.settingsValueAtom(id));
    const providers = get(serverEnvironment.providersValueAtom(id));
    if (settings === null || providers === null) return [];
    return [[id, skillInputs(settings, providers)] as const];
  }),
);

export function WorkspaceSkills() {
  const providersByEnvironment = useEnvironmentProviders();
  const roster = useAtomValue(rosterAtom);
  const plan = skillPlan(roster, useProjects(), providersByEnvironment, useServerConfigs());
  const keys = plan.sources.map((source) => JSON.stringify(source));
  const keysKey = JSON.stringify(keys);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The queue outlives the page and asks the machines; it learns which Spaces the page shows only from here.
  useEffect(
    () => skillQueue.plan(JSON.parse(keysKey) as string[], { complete: !plan.pending }),
    [keysKey, plan.pending],
  );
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
    { settled: roster.settled, offline: plan.offline },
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
          <span className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Refresh skills"
              aria-busy={loading}
              onClick={skillQueue.refresh}
            >
              <RefreshIcon refreshing={loading} />
            </Button>
            <ListMenu
              list="Skills"
              filter={filter}
              onFilter={(next) => listPrefs.filter("skills", next)}
              statuses={[["all", "All"], ...agents.map(({ key, label }) => [key, label] as const)]}
              sorts={[{ list: "skills", label: "Sort" }]}
            />
          </span>
        </div>
        {/* Rows already showing stay while a rescan runs; Refresh shows it is busy. */}
        {loading && skills.length === 0 ? (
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
