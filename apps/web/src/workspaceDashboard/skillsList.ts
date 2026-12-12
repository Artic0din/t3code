import {
  isProviderWorkspaceSnapshotScanning,
  type ProviderWorkspaceSnapshotRefreshState,
} from "@t3tools/client-runtime/providerSkills";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type {
  AgentToolsList,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ServerProvider,
} from "@t3tools/contracts";
import { isSkillDisabled } from "@t3tools/shared/agentTools";
import { AsyncResult } from "effect/reactivity";

import { isWorkspaceProject } from "./model";
import { byName, hasText, type SkillFilter, type Sorts } from "./sidebarLists";

export interface SkillRoster {
  /** Every enabled machine's Spaces are known, or it settled offline. */
  readonly settled: boolean;
  /** Each enabled machine, and whether its Spaces are known. */
  readonly live: ReadonlyMap<EnvironmentId, boolean>;
}

/** A machine's `tools.list`, or a scan of one folder by one agent. */
export type SkillSource =
  | {
      readonly kind: "list";
      readonly environmentId: EnvironmentId;
      readonly input: { readonly projectId?: ProjectId };
    }
  | {
      readonly kind: "scan";
      readonly environmentId: EnvironmentId;
      readonly instanceId: ProviderInstanceId;
      readonly cwd: string;
    };

export interface SkillPlan {
  /** Grouped by machine, in the order to ask. */
  readonly sources: ReadonlyArray<SkillSource>;
  /** Some enabled machine, or the roster itself, is not settled yet. */
  readonly pending: boolean;
  /** Enabled machines that settled offline. */
  readonly offline: number;
}

/**
 * One `tools.list` per reachable machine's copy of each Space, so skills that agents scan per
 * folder are included. A machine with no Space lists its agents' machine skills, and each Claude
 * scans the folder where its chats without a Space run: Claude lists skills only per folder.
 */
export function skillPlan(
  roster: SkillRoster,
  projects: ReadonlyArray<EnvironmentProject>,
  providersByEnvironment: ReadonlyMap<EnvironmentId, ReadonlyArray<ServerProvider>>,
  serverConfigs: ReadonlyMap<
    EnvironmentId,
    { readonly cwd: string; readonly scratchWorkspaceRoot?: string }
  >,
): SkillPlan {
  const sources: SkillSource[] = [];
  let pending = !roster.settled;
  let offline = 0;
  for (const [environmentId, live] of roster.live) {
    if (!live) {
      // Until the roster settles, a machine that is not live may still connect.
      if (roster.settled) offline += 1;
      continue;
    }
    const spaces = projects.filter(
      (project) => project.environmentId === environmentId && isWorkspaceProject(project),
    );
    for (const space of spaces) {
      sources.push({ kind: "list", environmentId, input: { projectId: space.id } });
    }
    if (spaces.length > 0) continue;
    sources.push({ kind: "list", environmentId, input: {} });
    const claudes = (providersByEnvironment.get(environmentId) ?? []).filter(
      (provider) => provider.driver === "claudeAgent" && provider.enabled,
    );
    if (claudes.length === 0) continue;
    const config = serverConfigs.get(environmentId);
    if (config === undefined) {
      pending = true;
      continue;
    }
    const cwd = config.scratchWorkspaceRoot ?? config.cwd;
    for (const { instanceId } of claudes) {
      sources.push({ kind: "scan", environmentId, instanceId, cwd });
    }
  }
  return { sources, pending, offline };
}

/** A folder scan's skills, shaped like a `tools.list` answer. */
export function scanAnswer(
  source: Extract<SkillSource, { kind: "scan" }>,
  provider: ServerProvider | undefined,
  refresh: ProviderWorkspaceSnapshotRefreshState,
  disabledSkills: ReadonlyArray<string>,
): AsyncResult.AsyncResult<AgentToolsList, unknown> {
  const snapshot = provider?.workspaceSnapshots?.find(({ cwd }) => cwd === source.cwd);
  if (snapshot === undefined) {
    // A failed scan sets no timer to retry while nothing else changes, so it has failed for now.
    return isProviderWorkspaceSnapshotScanning(refresh)
      ? AsyncResult.initial()
      : AsyncResult.fail(new Error(`Couldn't scan ${source.cwd}.`));
  }
  return AsyncResult.success({
    mcpServers: [],
    skills: snapshot.skills
      .filter((skill) => skill.enabled && !inHiddenFolder(skill.path))
      .map((skill) => ({
        name: skill.name,
        ...(skill.description === undefined ? {} : { description: skill.description }),
        providers: [source.instanceId],
        settingsEnabled: true,
        enabled: !isSkillDisabled(disabledSkills, skill.name),
      })),
  });
}

export interface SkillAnswer {
  readonly environmentId: EnvironmentId;
  readonly result: AsyncResult.AsyncResult<AgentToolsList, unknown>;
}

/** A skill-sync leftover, such as `skills/synced/<id>/.staging/<pid>/.replaced-<pid>-<rand>`. */
const isHiddenName = (name: string) => /(?:^|:)\./.test(name);
// Only below the skills folder: `.claude` above it is the agent's own home.
function inHiddenFolder(path: string) {
  const parts = path.split(/[\\/]/);
  const root = parts.lastIndexOf("skills");
  return parts.slice(root < 0 ? -2 : root + 1, -1).some((part) => part.startsWith("."));
}

export interface SkillRow {
  readonly name: string;
  readonly description?: string;
  /** The agents that can load it, by name. */
  readonly agents: ReadonlyArray<string>;
}

/** The skills an enabled agent on some machine can load, once each, by name. */
export function skillsView(
  answers: ReadonlyArray<SkillAnswer>,
  providersByEnvironment: ReadonlyMap<EnvironmentId, ReadonlyArray<ServerProvider>>,
  plan: Pick<SkillPlan, "pending" | "offline">,
) {
  const skills = new Map<string, { name: string; description?: string; agents: Set<string> }>();
  for (const { environmentId, result } of answers) {
    const providers = providersByEnvironment.get(environmentId);
    // A machine whose agents are not known yet names them by id.
    const agentsOf = (ids: ReadonlyArray<ProviderInstanceId>) =>
      providers === undefined
        ? ids
        : providers
            .filter((provider) => provider.enabled && ids.includes(provider.instanceId))
            .map(resolveProviderInstanceDisplayName);
    for (const skill of AsyncResult.getOrElse(result, () => null)?.skills ?? []) {
      const agents = agentsOf(skill.providers);
      if (!skill.enabled || agents.length === 0 || isHiddenName(skill.name)) continue;
      const key = skill.name.toLowerCase();
      const row = skills.get(key) ?? {
        name: skill.name,
        ...(skill.description === undefined ? {} : { description: skill.description }),
        agents: new Set<string>(),
      };
      for (const agent of agents) row.agents.add(agent);
      skills.set(key, row);
    }
  }
  return {
    skills: [...skills.values()]
      .map((row): SkillRow => ({ ...row, agents: [...row.agents].toSorted(byName) }))
      .toSorted((a, b) => byName(a.name, b.name)),
    loading: plan.pending || answers.some(({ result }) => result._tag === "Initial"),
    failed: plan.offline > 0 || answers.some(({ result }) => result._tag === "Failure"),
  };
}

/** The skills the filter keeps, by name or grouped by their first agent. */
export function arrangeSkills(
  skills: ReadonlyArray<SkillRow>,
  by: Sorts["skills"],
  filter: SkillFilter,
): ReadonlyArray<SkillRow> {
  const shown = skills.filter(
    (skill) =>
      hasText(filter, skill.name, skill.description ?? "") &&
      (filter.status === "all" || skill.agents.includes(filter.status)),
  );
  return by === "agent"
    ? shown.toSorted((a, b) => byName(a.agents[0] ?? "", b.agents[0] ?? ""))
    : shown;
}
