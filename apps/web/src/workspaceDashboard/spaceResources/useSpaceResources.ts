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
    const current = url;
    let retry: number | undefined;
    async function read(path: string) {
      const origin = await feedOrigin();
      const source = origin === null ? null : spaceFeedUrl(path, origin, project, repository);
      const data = source ? await loadSpaceResources(source, project, controller.signal) : null;
      if (controller.signal.aborted) return;
      setResult({ url: current, data });
      if (data === null) retry = window.setTimeout(() => void read(path), 60_000);
    }
    void read(feedPath);
    return () => {
      controller.abort();
      window.clearTimeout(retry);
    };
  }, [url, feedPath, environmentId, projectId, repository]);

  if (data === undefined && url !== null && result?.url !== url) {
    return { status: "loading", project };
  }
  const ready = data === undefined ? (url === null ? null : result?.data) : data;
  if (ready && !sameProject(project, ready.project)) return { status: "unavailable", project };
  return ready ? { status: "ready", project, data: ready } : { status: "unavailable", project };
}
