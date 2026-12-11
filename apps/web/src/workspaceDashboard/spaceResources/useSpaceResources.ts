import type { ScopedProjectRef } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { sameProject, type SpaceResourceData, type SpaceResourceState } from "./model";
import { loadSpaceResources, spaceFeedUrl } from "./resourceFetch";

export function useSpaceResources(
  project: ScopedProjectRef,
  { data, feedPath }: { readonly data?: SpaceResourceData; readonly feedPath?: string } = {},
): SpaceResourceState {
  const { environmentId, projectId } = project;
  const url =
    data === undefined && feedPath && typeof window !== "undefined"
      ? spaceFeedUrl(feedPath, window.location.origin, project)
      : null;
  const [result, setResult] = useState<{
    readonly url: string;
    readonly data: SpaceResourceData | null;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A feed read follows the selected project and aborts when its scope changes.
  useEffect(() => {
    if (url === null) return;
    const controller = new AbortController();
    void loadSpaceResources(url, { environmentId, projectId }, controller.signal).then((data) => {
      if (!controller.signal.aborted) setResult({ url, data });
    });
    return () => controller.abort();
  }, [url, environmentId, projectId]);

  if (data === undefined && url !== null && result?.url !== url) {
    return { status: "loading", project };
  }
  const ready = data === undefined ? (url === null ? null : result?.data) : data;
  if (ready && !sameProject(project, ready.project)) return { status: "unavailable", project };
  return ready ? { status: "ready", project, data: ready } : { status: "unavailable", project };
}
