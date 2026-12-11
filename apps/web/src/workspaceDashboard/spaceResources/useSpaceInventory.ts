import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { ThreadSnapshotLoader } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import { AsyncResult, Atom } from "effect/reactivity";
import { useContext, useEffect, useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { environmentPresentations } from "~/state/presentation";
import { environmentSession } from "~/state/session";
import { environmentThreadStateAtom } from "~/state/threads";

import type { Space, WorkspaceThread } from "../model";
import type { useSpaceHistory } from "../useSpaceHistory";
import { describeFile, type SpaceFile } from "./model";
import {
  distinctSpaceFiles,
  filesFromThread,
  mergeFileIndex,
  readFileIndex,
  saveFileIndex,
} from "./spaceInventory";

type SnapshotKey = readonly [thread: string, lastPrompt: string | null, lastFinish: string | null];
type Snapshot =
  | { readonly status: "ready"; readonly files: readonly SpaceFile[] }
  | { readonly status: "loading" | "offline" | "unavailable" | "missing" };

const requests = Semaphore.makeUnsafe(4);
const noFiles: readonly SpaceFile[] = [];
const noLead = Atom.make(noFiles);

const observedLeadFiles = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  let previous = noFiles;
  return Atom.make((get) => {
    const result = get(environmentThreadStateAtom(ref.environmentId, ref.threadId));
    const state = AsyncResult.getOrElse(result, () => undefined);
    const projection = state && Option.getOrUndefined(state.data);
    const files = projection ? filesFromThread(ref, projection) : noFiles;
    if (JSON.stringify(files) !== JSON.stringify(previous)) previous = files;
    return previous;
  });
});

const threadFilesAtom = Atom.family((key: string) => {
  const [thread] = JSON.parse(key) as SnapshotKey;
  const ref = parseThreadKey(thread);
  return connectionAtomRuntime
    .atom((get): Effect.Effect<Snapshot, never, ThreadSnapshotLoader> => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(ref.environmentId)),
      );
      const phase = get(environmentPresentations.connectionPhaseAtom(ref.environmentId));
      if (phase === "connecting" || phase === "reconnecting")
        return Effect.succeed({ status: "loading" });
      if (phase !== "connected" || prepared === null) return Effect.succeed({ status: "offline" });
      return Effect.gen(function* () {
        const loader = yield* ThreadSnapshotLoader;
        const result = yield* requests.withPermit(
          loader.load(prepared, ref.threadId, { deferTurns: false }),
        );
        switch (result._tag) {
          case "present":
            return { status: "ready", files: filesFromThread(ref, result.snapshot.projection) };
          case "missing":
            return { status: "missing" };
          case "unavailable":
            return { status: "unavailable" };
        }
      });
    })
    .pipe(Atom.setIdleTTL(0));
});

const inventoryAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const entries = JSON.parse(key) as readonly string[];
    return entries.map((snapshot) => {
      const result = get(threadFilesAtom(snapshot));
      const value = result.waiting
        ? ({ status: "loading" } as const)
        : AsyncResult.getOrElse(
            result,
            () =>
              ({
                status: result._tag === "Failure" ? "unavailable" : "loading",
              }) as const,
          );
      const [id] = JSON.parse(snapshot) as SnapshotKey;
      return { id, snapshot, value };
    });
  }),
);

function withThread(file: SpaceFile, { ref, thread }: WorkspaceThread): SpaceFile {
  return {
    ...file,
    thread: { ref, projectId: thread.projectId, title: thread.title },
  };
}

function snapshotKey({ ref, thread }: WorkspaceThread) {
  const shell = thread.source;
  if (shell.latestRunId === null && shell.latestUserMessageAt === null) return [];
  return [
    JSON.stringify([
      threadKey(ref),
      shell.latestUserMessageAt ? DateTime.formatIso(shell.latestUserMessageAt) : null,
      shell.latestRunCompletedAt ? DateTime.formatIso(shell.latestRunCompletedAt) : null,
    ] satisfies SnapshotKey),
  ];
}

export function useSpaceInventory(
  space: Space | undefined,
  history: ReturnType<typeof useSpaceHistory>["history"],
  lead: ScopedThreadRef | null,
  showFiles: boolean,
) {
  const threads = space?.threads ?? [];
  const keys = showFiles ? threads.flatMap(snapshotKey).sort() : [];
  const reads = useAtomValue(inventoryAtom(JSON.stringify(keys)));
  const leadFiles = useAtomValue(lead ? observedLeadFiles(threadKey(lead)) : noLead);
  const registry = useContext(RegistryContext);
  const [index, setIndex] = useState(readFileIndex);

  const byKey = new Map(threads.map((row) => [threadKey(row.ref), row]));
  const observations = reads.flatMap(({ id, value }) => {
    const row = byKey.get(id);
    return row && value.status === "ready"
      ? [
          {
            ref: row.ref,
            files: value.files.map((file) => withThread(file, row)),
          },
        ]
      : [];
  });
  if (lead && leadFiles.length > 0) {
    const row = byKey.get(threadKey(lead));
    if (row)
      observations.push({ ref: lead, files: leadFiles.map((file) => withThread(file, row)) });
  }
  const removed = reads.flatMap(({ id, value }) => (value.status === "missing" ? [id] : []));
  for (const [key, files] of Object.entries(index)) {
    if (byKey.has(key)) continue;
    const thread = files[0]?.thread;
    if (!thread) continue;
    const source = history.find(({ scope }) => scope.environmentId === thread.ref.environmentId);
    if (
      source?.removed?.has(thread.ref.threadId) ||
      (source?.complete &&
        source.scope.projectIds.includes(thread.projectId) &&
        !source.known.has(thread.ref.threadId))
    ) {
      removed.push(key);
    }
  }

  const next = mergeFileIndex(index, observations, removed);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep file metadata across bounded snapshots and page reloads.
  useEffect(() => {
    if (next !== index) {
      saveFileIndex(next);
      // oxlint-disable-next-line react/set-state-in-effect -- Reflect the device index just written, including when storage is disabled.
      setIndex(next);
    }
  }, [index, next]);

  const files = (showFiles ? threads : []).flatMap((row) =>
    (next[threadKey(row.ref)] ?? noFiles).map((file) => ({
      ...withThread(file, row),
      ...(row.thread.pinnedAt !== null && file.asset && describeFile(file).category === "docs"
        ? { pinned: true }
        : {}),
    })),
  );
  const affected = (status: Snapshot["status"]) => [
    ...new Set<EnvironmentId>(
      reads.flatMap(({ id, value }) =>
        value.status === status ? [parseThreadKey(id).environmentId] : [],
      ),
    ),
  ];
  const offline = affected("offline");
  const unavailable = affected("unavailable");
  return {
    files: distinctSpaceFiles(files),
    loading: reads.some(({ value }) => value.status === "loading"),
    offline,
    unavailable,
    known: showFiles || !threads.some((row) => snapshotKey(row).length > 0),
    retry: () => {
      for (const { snapshot, value } of reads) {
        if (value.status === "unavailable" || value.status === "offline")
          registry.refresh(threadFilesAtom(snapshot));
      }
    },
  };
}
