import type { ScopedProjectRef } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { feedOrigin } from "../feedOrigin";
import { sameProject, type SpaceResourceData, type SpaceResourceState } from "./model";
import { loadSpaceResources, spaceFeedUrl } from "./resourceFetch";

export function useSpaceResources(
  project: ScopedProjectRef,
  {
    data,
    feedPath,
    repository,
  }: {
    readonly data?: SpaceResourceData;
    readonly feedPath?: string;
    readonly repository?: string;
  } = {},
): SpaceResourceState {
  const { environmentId, projectId } = project;
  const url =
    data === undefined && feedPath && typeof window !== "undefined"
      ? spaceFeedUrl(feedPath, window.location.origin, project, repository)
      : null;
  const [result, setResult] = useState<{
    readonly url: string;
    readonly data: SpaceResourceData | null;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A feed read follows the selected project and aborts when its scope changes.
  useEffect(() => {
    if (url === null || !feedPath) return;
    const controller = new AbortController();
    const project = { environmentId, projectId };
    void feedOrigin()
      .then((origin) => {
        const source = spaceFeedUrl(feedPath, origin, project, repository);
        return source ? loadSpaceResources(source, project, controller.signal) : null;
      })
      .then((data) => {
        if (!controller.signal.aborted) setResult({ url, data });
      });
    return () => controller.abort();
  }, [url, feedPath, environmentId, projectId, repository]);

  if (data === undefined && url !== null && result?.url !== url) {
    return { status: "loading", project };
  }
  const ready = data === undefined ? (url === null ? null : result?.data) : data;
  if (ready && !sameProject(project, ready.project)) return { status: "unavailable", project };
  return ready ? { status: "ready", project, data: ready } : { status: "unavailable", project };
}
