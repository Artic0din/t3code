import type { ScopedProjectRef } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { feedOrigin } from "../feedOrigin";
import { sameProject, type SpaceResourceData, type SpaceResourceState } from "./model";
import { loadSpaceResources, spaceFeedUrl } from "./resourceFetch";

type FeedProject = ScopedProjectRef & { readonly repository?: string };

function scopeFeedEntries(data: SpaceResourceData): SpaceResourceData {
  const { environmentId, projectId } = data.project;
  const scopedId = (id: string) => JSON.stringify([environmentId, projectId, id]);
  return {
    ...data,
    files: data.notConnected?.includes("files")
      ? []
      : data.files.map((file) => ({ ...file, id: scopedId(file.id) })),
    meetings: data.notConnected?.includes("meetings")
      ? []
      : data.meetings.map((meeting) => ({ ...meeting, id: scopedId(meeting.id) })),
  };
}

export function useSpaceResources(
  project: ScopedProjectRef,
  {
    data,
    feedPath,
    copies,
    catchUpProject = project,
  }: {
    readonly data?: SpaceResourceData;
    readonly feedPath?: string;
    readonly copies?: readonly FeedProject[];
    readonly catchUpProject?: ScopedProjectRef;
  } = {},
): SpaceResourceState {
  const sources = data === undefined && feedPath ? JSON.stringify(copies ?? [project]) : "";
  const [result, setResult] = useState<{
    readonly sources: string;
    readonly feedPath: string;
    readonly data: readonly SpaceResourceData[];
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Abort the old feed reads when the Space's membership changes.
  useEffect(() => {
    if (!sources || !feedPath) return;
    const controller = new AbortController();
    const projects = JSON.parse(sources) as readonly FeedProject[];
    void feedOrigin()
      .then((origin) =>
        Promise.all(
          projects.map((copy) => {
            const url =
              origin === null ? null : spaceFeedUrl(feedPath, origin, copy, copy.repository);
            return url ? loadSpaceResources(url, copy, controller.signal) : null;
          }),
        ),
      )
      .then((data) => {
        if (!controller.signal.aborted)
          setResult({
            sources,
            feedPath,
            data: data.flatMap((copy) => (copy ? [scopeFeedEntries(copy)] : [])),
          });
      });
    return () => controller.abort();
  }, [sources, feedPath]);

  if (data !== undefined) {
    return sameProject(project, data.project)
      ? { status: "ready", project, data }
      : { status: "unavailable", project };
  }
  if (!sources) return { status: "unavailable", project };
  if (result?.sources !== sources || result.feedPath !== feedPath) {
    return { status: "loading", project };
  }
  if (result.data.length === 0) return { status: "unavailable", project };

  const catchUp = result.data.find((copy) => sameProject(copy.project, catchUpProject))?.catchUp;
  return {
    status: "ready",
    project,
    data: {
      project,
      files: result.data.flatMap((copy) => copy.files),
      meetings: result.data.flatMap((copy) => copy.meetings),
      notConnected: ["files", "meetings"].filter((type) =>
        result.data.every((copy) => copy.notConnected?.includes(type)),
      ),
      ...(catchUp ? { catchUp } : {}),
    },
  };
}
