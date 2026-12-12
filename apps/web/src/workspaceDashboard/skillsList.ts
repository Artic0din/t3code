import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type {
  AgentToolsList,
  AgentToolsSkill,
  EnvironmentId,
  ProjectId,
  ServerProvider,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

import { isWorkspaceProject } from "./model";

export interface SkillQuery {
  readonly environmentId: EnvironmentId;
  readonly input: { readonly projectId?: ProjectId };
}

/**
 * One `tools.list` per machine's copy of each Space, so skills that agents scan per folder are
 * included. A machine with no Space lists the skills its agents have anywhere.
 */
export function skillQueries(
  projects: ReadonlyArray<EnvironmentProject>,
  environmentIds: Iterable<EnvironmentId>,
): SkillQuery[] {
  const spaces = projects.filter(isWorkspaceProject);
  const withSpace = new Set(spaces.map((project) => project.environmentId));
  return [
    ...spaces.map((project) => ({
      environmentId: project.environmentId,
      input: { projectId: project.id },
    })),
    ...[...environmentIds]
      .filter((environmentId) => !withSpace.has(environmentId))
      .map((environmentId) => ({ environmentId, input: {} })),
  ];
}

export interface SkillAnswer {
  readonly environmentId: EnvironmentId;
  readonly result: AsyncResult.AsyncResult<AgentToolsList, unknown>;
}

/** The skills an enabled agent on some machine can load, once each, by name. */
export function skillsView(
  answers: ReadonlyArray<SkillAnswer>,
  providersByEnvironment: ReadonlyMap<EnvironmentId, ReadonlyArray<ServerProvider>>,
) {
  const skills = new Map<string, AgentToolsSkill>();
  for (const { environmentId, result } of answers) {
    const providers = providersByEnvironment.get(environmentId);
    const runs = (skill: AgentToolsSkill) =>
      providers === undefined ||
      skill.providers.some((id) =>
        providers.some((provider) => provider.instanceId === id && provider.enabled),
      );
    for (const skill of AsyncResult.getOrElse(result, () => null)?.skills ?? []) {
      const key = skill.name.toLowerCase();
      if (skill.enabled && !skills.has(key) && runs(skill)) skills.set(key, skill);
    }
  }
  return {
    skills: [...skills.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
    loading: answers.length === 0 || answers.some(({ result }) => result._tag === "Initial"),
    failed: answers.some(({ result }) => result._tag === "Failure"),
  };
}
