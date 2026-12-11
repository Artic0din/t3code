import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";

import { useClientSettings } from "../hooks/useSettings";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { useSnoozeWakeClock } from "../components/Sidebar.logic";
import {
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useQuietThreadShells,
} from "../state/entities";

import { usePrimaryEnvironmentId } from "../state/environments";
import { useKnownLeads, useRememberLeads } from "./knownLeads";
import { deriveWorkspace, requestKey } from "./model";
import { useHiddenRequests } from "./hiddenRequests";
import { pendingSidebarRemovalKeysAtom } from "./pendingSidebarRemovals";

export function useWorkspace() {
  const projects = useProjects();
  const shells = useQuietThreadShells();
  const pendingRemovals = useAtomValue(pendingSidebarRemovalKeysAtom);
  const threads = shells.filter(
    ({ environmentId, id }) => !pendingRemovals.has(threadKey({ environmentId, threadId: id })),
  );
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const now = useSnoozeWakeClock(threads);
  const { isHidden, hide } = useHiddenRequests();
  const grouping = useClientSettings(selectProjectGroupingSettings);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const knownLeads = useKnownLeads();
  const workspace = deriveWorkspace(
    projects,
    threads,
    now,
    isHidden,
    grouping,
    primaryEnvironmentId,
    knownLeads,
  );
  // Before every machine's list is in, a chat can lead only until the real lead arrives.
  useRememberLeads(bootstrapped ? workspace.spaces : [], knownLeads);
  function showHidden() {
    for (const request of workspace.hidden) hide(requestKey(request), 0);
  }
  return { workspace, bootstrapped, showHidden };
}
