/* oxlint-disable t3code/no-untranslated-copy -- Legacy workspace labels are English-only. */
import { part, plural, useGT, useMessages } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AgentToolsList, WS_METHODS } from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import {
  BotIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  PuzzleIcon,
  SquareTerminalIcon,
} from "lucide-react";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { useClientSettings } from "../hooks/useSettings";
import { useNowMinute } from "../hooks/useNowMinute";
import { formatDayAwareTimestamp } from "../timestampFormat";
import { useEffect, useState, useSyncExternalStore } from "react";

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
  type SkillRow,
  type SkillSource,
} from "./skillsList";
import { listPrefs, useListPrefs } from "./workspaceSync";
import { DashboardPage, WorkspaceSearch } from "./WorkspaceSpaceLayout";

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
  const [selected, setSelected] = useState<string | null>(null);
  const current = shown.find((skill) => skill.name === selected) ?? shown[0];
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const now = useNowMinute();
  const messages = useMessages();
  const scannedAt = queued.lastScan === undefined ? null : new Date(queued.lastScan).toJSON();
  const lastScan =
    scannedAt &&
    formatDayAwareTimestamp(
      scannedAt,
      timestampFormat,
      Date.parse(now + ":00.000Z"),
      undefined,
      messages,
    );
  const gt = useGT();
  const choices = [
    { value: "all", label: gt`All agents` },
    ...agents.map(({ key, label }) => ({ value: key, label })),
  ];
  const empty =
    skills.length === 0
      ? loading || failed
        ? null
        : gt`No skills found`
      : shown.length === 0
        ? loading || failed
          ? gt`No matching skills in the results so far`
          : gt`No matching skills`
        : null;
  return (
    <DashboardPage title="Skills">
      <div data-spaces="">
        <div data-space-title="">
          <h1>Skills</h1>
          <span className="flex items-center gap-1">
            {lastScan && (
              <span className="me-2 text-xs text-muted-foreground">
                {gt`Last scan ${{ time: lastScan }}`}
              </span>
            )}
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={gt`Refresh skills`}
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
        <div className="mb-5 flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-[1_1_12rem]">
            <WorkspaceSearch
              label={gt`Search skills`}
              value={filter.text}
              onChange={(text) => listPrefs.filter("skills", { ...filter, text })}
            />
          </div>
          {agents.length > 1 && (
            <div className="w-44 max-w-full">
              <Select
                items={choices}
                value={filter.status}
                onValueChange={(value) => {
                  if (value !== null) listPrefs.filter("skills", { ...filter, status: value });
                }}
              >
                <SelectTrigger aria-label={gt`Filter skills by agent`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {choices.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          )}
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
        {current && (
          <div className="grid min-w-0 overflow-hidden rounded-xl border bg-card @min-[42rem]:grid-cols-[36%_minmax(0,1fr)]">
            <ul
              data-skill-rows=""
              aria-label={gt`Skills`}
              className="max-h-[min(32dvh,20rem)] min-w-0 overflow-y-auto overscroll-contain border-b p-1.5 @min-[42rem]:max-h-[max(24rem,calc(100dvh-15rem))] @min-[42rem]:border-e @min-[42rem]:border-b-0"
            >
              {shown.map((skill) => (
                <li key={skill.name}>
                  <button
                    type="button"
                    aria-pressed={current.name === skill.name}
                    onClick={() => setSelected(skill.name)}
                    className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-start text-sm hover:bg-(--dashboard-band) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:bg-(--home-rail-active) aria-pressed:text-(--workspace-blue)"
                  >
                    <PuzzleIcon aria-hidden className="size-4 shrink-0" />
                    <strong className="min-w-0 flex-1 wrap-anywhere font-medium">
                      {skill.name}
                    </strong>
                    {current.name === skill.name && (
                      <ChevronRightIcon aria-hidden className="size-3.5 shrink-0" />
                    )}
                  </button>
                </li>
              ))}
            </ul>
            <SkillDetails key={current.name} skill={current} />
          </div>
        )}
      </div>
    </DashboardPage>
  );
}

function SkillDetails({ skill }: { readonly skill: SkillRow }) {
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => setFailed(true),
    onCopy: () => setFailed(false),
  });
  return (
    <section className="min-w-0 p-5 wrap-anywhere @min-[42rem]:p-8">
      <div className="mb-4 grid size-12 place-items-center rounded-xl bg-(--home-rail-active) text-(--workspace-blue)">
        <SquareTerminalIcon aria-hidden className="size-6" />
      </div>
      <h2 className="text-xl font-semibold tracking-tight">{skill.name}</h2>
      {skill.description && (
        <p className="mt-2 text-sm/6 whitespace-pre-wrap text-muted-foreground">
          {skill.description}
        </p>
      )}
      <div className="mt-7 mb-2 flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-semibold">{gt`Available to`}</h3>
        <span className="text-xs text-muted-foreground">
          {gt`${plural({ count: skill.agents.length }, { one: part`${{ count: skill.agents.length }} agent`, other: part`${{ count: skill.agents.length }} agents` })}`}
        </span>
      </div>
      <ul className="mb-6 divide-y rounded-lg border">
        {skill.agents.map((agent) => (
          <li key={agent.key} className="flex items-center gap-2.5 px-3 py-2.5 text-sm">
            <BotIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            {agent.label}
            <CheckIcon aria-hidden className="ms-auto size-4 shrink-0 text-(--workspace-blue)" />
          </li>
        ))}
      </ul>
      <Button size="sm" variant="outline" onClick={() => copyToClipboard(skill.name)}>
        {isCopied && !failed ? (
          <>
            <CheckIcon />
            {gt`Copied`}
          </>
        ) : (
          <>
            <CopyIcon />
            {gt`Copy skill name`}
          </>
        )}
      </Button>
      {failed && (
        <p role="alert" className="mt-2 text-sm text-muted-foreground">
          {gt`Couldn’t copy the skill name`}
        </p>
      )}
    </section>
  );
}
