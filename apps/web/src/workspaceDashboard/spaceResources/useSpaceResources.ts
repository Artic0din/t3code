import type { ScopedProjectRef } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { feedOrigin } from "../feedOrigin";
import { sameProject, type SpaceResourceData, type SpaceResourceState } from "./model";
import { loadSpaceResources, spaceFeedUrl } from "./resourceFetch";

type FeedProject = ScopedProjectRef & { readonly repository?: string };
type FeedRead = {
  readonly data: readonly (SpaceResourceData | null)[];
  readonly failures: number;
  readonly offline: boolean;
};

function scopeFeedEntries(data: SpaceResourceData, key: string): SpaceResourceData {
  const scopedId = (id: string) => JSON.stringify([key, id]);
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

function feedKey(project: FeedProject) {
  return project.repository ?? JSON.stringify([project.environmentId, project.projectId]);
}

export function useSpaceResources(
  project: ScopedProjectRef,
  {
    data,
    feedPath,
    copies,
    enabled = true,
    lead,
  }: {
    readonly data?: SpaceResourceData;
    readonly feedPath?: string;
    readonly copies?: readonly FeedProject[];
    readonly enabled?: boolean;
    /** The copy that holds the lead chat, whose feed carries the lead's catch-up. */
    readonly lead?: FeedProject;
  } = {},
): SpaceResourceState {
  const projects = new Map<string, FeedProject[]>();
  // Copies of one repository share a read. The lead's goes first so that read is its own.
  for (const copy of [...(lead ? [lead] : []), ...(copies ?? [project])]) {
    const key = feedKey(copy);
    const group = projects.get(key);
    if (!group) projects.set(key, [copy]);
    else if (!group.some((project) => sameProject(project, copy))) group.push(copy);
  }
  const sources = data === undefined && feedPath ? JSON.stringify([...projects.entries()]) : "";
  const [result, setResult] = useState<{
    readonly key: string;
    readonly attempt: number;
    readonly read: FeedRead;
  }>();
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt((value) => value + 1);
  const key = JSON.stringify([project.environmentId, project.projectId, feedPath, sources]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read each unique feed and stop its retries when the tab closes.
  useEffect(() => {
    if (!enabled || !sources || !feedPath) return;
    const controller = new AbortController();
    const sourcesToRead = JSON.parse(sources) as readonly (readonly [
      string,
      readonly FeedProject[],
    ])[];
    let scheduled: number | undefined;
    async function read(path: string) {
      const origin = await feedOrigin();
      if (controller.signal.aborted) return;
      const next = await Promise.all(
        sourcesToRead.map(async ([sourceKey, list]) => {
          const copy = list[0]!;
          const url =
            origin === null
              ? null
              : spaceFeedUrl(path, origin, copy, copy.repository, list.slice(1));
          const found =
            url === null ? null : await loadSpaceResources(url, copy, controller.signal);
          return found && scopeFeedEntries(found, sourceKey);
        }),
      );
      if (controller.signal.aborted) return;
      const failures = next.filter((entry) => entry === null).length;
      setResult((previous) => ({
        key,
        attempt,
        read: {
          data: next.map(
            (entry, index) =>
              entry ?? (previous?.key === key ? (previous.read.data[index] ?? null) : null),
          ),
          failures,
          offline: !navigator.onLine,
        },
      }));
      // Each read waits for the last to settle, so they never stack. An empty answer can fill
      // while the tab is open, so it is read again like a failed one.
      scheduled = window.setTimeout(() => void read(path), 60_000);
    }
    function reconnect() {
      setAttempt((value) => value + 1);
    }
    window.addEventListener("online", reconnect);
    void read(feedPath);
    return () => {
      controller.abort();
      window.clearTimeout(scheduled);
      window.removeEventListener("online", reconnect);
    };
  }, [enabled, sources, feedPath, key, attempt]);

  if (data !== undefined) {
    return sameProject(project, data.project)
      ? { status: "ready", project, data }
      : { status: "unavailable", project };
  }
  if (!sources) return { status: "disconnected", project };
  if (result?.key !== key) {
    return navigator.onLine
      ? { status: "loading", project }
      : { status: "offline", project, retry };
  }
  const { failures, offline } = result.read;
  const available = result.read.data.filter((entry) => entry !== null);
  if (available.length === 0 && failures > 0)
    return { status: offline ? "offline" : "unavailable", project, retry };

  // Another copy's catch-up was written by another chat.
  const catchUp = lead
    ? result.read.data[[...projects.keys()].indexOf(feedKey(lead))]?.catchUp
    : undefined;
  const trouble =
    failures === 0
      ? undefined
      : failures < result.read.data.length
        ? "partial"
        : offline
          ? "offline"
          : "unavailable";
  return {
    status: "ready",
    project,
    ...(trouble ? { trouble, retry } : {}),
    ...(result.attempt !== attempt ? { refreshing: true } : {}),
    data: {
      project,
      files: available.flatMap((copy) => copy.files),
      meetings: available.flatMap((copy) => copy.meetings),
      notConnected: ["files", "meetings"].filter((type) =>
        available.every((copy) => copy.notConnected?.includes(type)),
      ),
      ...(catchUp ? { catchUp } : {}),
    },
  };
}
