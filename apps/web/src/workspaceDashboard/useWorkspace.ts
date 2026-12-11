import { useEffect, useState } from "react";
import { type ScopedProjectRef } from "@t3tools/contracts";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { useClientSettings } from "../hooks/useSettings";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { useSnoozeWakeClock } from "../components/Sidebar.logic";
import {
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useHiddenThreadKeys,
  useQuietThreadShells,
} from "../state/entities";

import { usePrimaryEnvironmentId } from "../state/environments";
import { deriveWorkspace, spaceHolds } from "./model";
import { useHiddenRequests } from "./hiddenRequests";

import { useSpaceHistory } from "./useSpaceHistory";

const leadStorageKey = "t3-workspace-space-leads-v1";
const noKnownLeads: ReadonlySet<string> = new Set();

function readKnownLeads(): ReadonlySet<string> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(leadStorageKey) ?? "[]");
    return Array.isArray(value)
      ? new Set(value.filter((key) => typeof key === "string"))
      : noKnownLeads;
  } catch {
    return noKnownLeads;
  }
}

export function useWorkspace(projectRef?: ScopedProjectRef, showOlder = false) {
  const [knownLeads, setKnownLeads] = useState(() =>
    projectRef ? readKnownLeads() : noKnownLeads,
  );
  const projects = useProjects();
  const threads = useQuietThreadShells();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const now = useSnoozeWakeClock(threads);
  const { isHidden, showAll } = useHiddenRequests();
  const grouping = useClientSettings(selectProjectGroupingSettings);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const workspace = deriveWorkspace(
    projects,
    threads,
    now,
    isHidden,
    grouping,
    primaryEnvironmentId,
    knownLeads,
  );
  const space =
    projectRef && workspace.spaces.find((candidate) => spaceHolds(candidate, projectRef));
  const leadKey = space && space.lead ? threadKey(space.lead.ref) : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Remember actual lead identities when a pin or name changes later.
  useEffect(() => {
    if (leadKey === undefined || knownLeads.has(leadKey)) return;
    const next = new Set([...readKnownLeads(), ...knownLeads, leadKey]);
    try {
      window.localStorage.setItem(leadStorageKey, JSON.stringify([...next]));
    } catch {
      // The current page still remembers the lead when storage is disabled.
    }
    // oxlint-disable-next-line react/set-state-in-effect -- Share the observed lead with the current page after recording it.
    setKnownLeads(next);
  }, [knownLeads, leadKey]);
  const spaceHistory = useSpaceHistory(space || undefined, showOlder);
  const hidden = useHiddenThreadKeys();
  const current = new Set(
    threads.map((thread) =>
      threadKey({
        environmentId: thread.environmentId,
        threadId: thread.id,
      }),
    ),
  );
  const older = spaceHistory.history.flatMap(({ threads }) =>
    threads.filter((thread) => {
      const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
      return !current.has(key) && !hidden.has(key);
    }),
  );
  return {
    workspace:
      older.length === 0
        ? workspace
        : deriveWorkspace(
            projects,
            [...threads, ...older],
            now,
            isHidden,
            grouping,
            primaryEnvironmentId,
            knownLeads,
          ),
    bootstrapped,
    showHidden: showAll,
    spaceHistory,
  };
}
