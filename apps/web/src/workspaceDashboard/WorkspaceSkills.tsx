/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { useAtomValue } from "@effect/atom-react";
import {
  dedupeProviderSkillsByName,
  isProviderSkillUserInvocable,
} from "@t3tools/client-runtime/providerSkills";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";

import { primaryServerProvidersAtom } from "../state/server";
import { DashboardPage } from "./WorkspaceSpaceLayout";

export function WorkspaceSkills() {
  const skills = dedupeProviderSkillsByName(
    useAtomValue(primaryServerProvidersAtom)
      .filter((provider) => provider.enabled)
      .flatMap((provider) => provider.skills.filter(isProviderSkillUserInvocable)),
  );
  return (
    <DashboardPage title="Skills">
      <div data-spaces="">
        <h1>Skills</h1>
        {skills.length === 0 ? <p className="text-muted-foreground">No skills found</p> : null}
        <ul data-space-rows="">
          {skills.map((skill) => {
            const about = skill.shortDescription ?? skill.description;
            return (
              <li key={skill.name}>
                <span className="grid min-w-0 px-2 py-2">
                  <strong>{formatProviderSkillDisplayName(skill)}</strong>
                  {about ? <small>{about}</small> : null}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </DashboardPage>
  );
}
