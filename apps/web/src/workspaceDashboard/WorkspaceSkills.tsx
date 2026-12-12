/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";

import { useProjects } from "../state/entities";
import { useEnvironmentProviders } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { skillQueries, skillsView, type SkillAnswer, type SkillQuery } from "./skillsList";
import { DashboardPage } from "./WorkspaceSpaceLayout";

// Keyed by the queries' JSON, so the same set of Spaces reads the same atom.
const skillListsAtom = Atom.family((key: string) =>
  Atom.make((get): SkillAnswer[] =>
    (JSON.parse(key) as SkillQuery[]).map((query) => ({
      environmentId: query.environmentId,
      result: get(serverEnvironment.toolsList(query)),
    })),
  ),
);

export function WorkspaceSkills() {
  const providersByEnvironment = useEnvironmentProviders();
  const queries = skillQueries(useProjects(), providersByEnvironment.keys());
  const { skills, loading, failed } = skillsView(
    useAtomValue(skillListsAtom(JSON.stringify(queries))),
    providersByEnvironment,
  );
  const notice = failed
    ? skills.length === 0
      ? "Couldn’t load skills"
      : "Some skills couldn’t be loaded"
    : skills.length > 0
      ? null
      : loading
        ? "Loading skills"
        : "No skills found";
  return (
    <DashboardPage title="Skills">
      <div data-spaces="">
        <h1>Skills</h1>
        {notice ? (
          <p role={failed ? "alert" : "status"} className="text-muted-foreground">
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
