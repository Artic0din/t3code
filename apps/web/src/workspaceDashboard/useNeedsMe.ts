import type { Workspace } from "./model";
import { useHandledRequests } from "./requestOutcomes";
import { useWorkspaceDecisions } from "./WorkspaceDecisions";

/** What waits on the user, for Home and the sidebar to list and count alike. */
export function useNeedsMe({ spaces, waiting }: Workspace) {
  const decisions = useWorkspaceDecisions(spaces);
  const openDecisions = decisions.filter((row) => row.card.status === "open");
  const requests = useHandledRequests(
    waiting,
    openDecisions.map((row) => row.card.key),
  );
  return {
    decisions,
    openDecisions,
    requests,
    count: requests.waiting.length + openDecisions.length,
  };
}
