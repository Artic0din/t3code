import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { ThreadSnapshotLoader } from "@t3tools/client-runtime/state/threads";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import { AsyncResult, Atom } from "effect/reactivity";
import { useContext } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { environmentPresentations } from "~/state/presentation";
import { environmentSession } from "~/state/session";

import type { Space, WorkspaceThread } from "../model";
import { describeFile, type SpaceFile } from "./model";
import { filesFromThread, leavesOutFiles } from "./spaceInventory";

type SnapshotKey = readonly [thread: string, lastPrompt: string | null, lastFinish: string | null];
type ChatFiles = { readonly files: readonly SpaceFile[]; readonly partial: boolean };
type Snapshot =
  | ({ readonly status: "ready" } & ChatFiles)
  | { readonly status: "loading" | "offline" | "unavailable" };

try {
  // An earlier build kept a growing file index here, in the storage T3's unsent drafts share.
  window.localStorage.removeItem("t3-workspace-space-files-v1");
} catch {
  // Storage is disabled, so nothing was kept.
}

const requests = Semaphore.makeUnsafe(4);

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
            return {
              status: "ready",
              files: filesFromThread(ref, result.snapshot.projection),
              partial:
                result.history?.hasMoreHistory === true ||
                leavesOutFiles(result.snapshot.projection),
            };
          case "missing":
            return { status: "ready", files: [], partial: false };
          case "unavailable":
            return { status: "unavailable" };
        }
      });
    })
    .pipe(Atom.setIdleTTL("5 minutes"));
});

const none: ChatFiles = { files: [], partial: false };
/** What each chat held when it was last read, to list while it can't be read. */
const lastReads = new Map<string, ChatFiles>();

const inventoryAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const entries = JSON.parse(key) as readonly string[];
    return entries.map((snapshot) => {
      const result = get(threadFilesAtom(snapshot));
      const value: Snapshot = result.waiting
        ? { status: "loading" }
        : AsyncResult.getOrElse(result, () => ({
            status: result._tag === "Failure" ? "unavailable" : "loading",
          }));
      const [id] = JSON.parse(snapshot) as SnapshotKey;
      if (value.status === "ready") {
        // Keep the last two 40-chat inventories while switching between Spaces.
        lastReads.delete(id);
        lastReads.set(id, value);
        if (lastReads.size > 80) lastReads.delete(lastReads.keys().next().value!);
      }
      const { files, partial } = lastReads.get(id) ?? none;
      return { id, snapshot, status: value.status, files, partial };
    });
  }),
);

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

export function useSpaceInventory(space: Space | undefined, showFiles: boolean) {
  const registry = useContext(RegistryContext);
  const threads = space?.threads ?? [];
  const everyKey = threads.flatMap(snapshotKey);
  // shortcut: only the 40 newest chats, until T3 can list a chat's files without its whole snapshot.
  const keys = everyKey.slice(0, 40).sort();
  const reads = useAtomValue(inventoryAtom(JSON.stringify(showFiles ? keys : [])));

  const byKey = new Map(threads.map((row) => [threadKey(row.ref), row]));
  const files = reads.flatMap((read): SpaceFile[] => {
    const row = byKey.get(read.id);
    if (!row) return [];
    const { ref, thread } = row;
    return read.files.map((file) => ({
      ...file,
      thread: { ref, projectId: thread.projectId, title: thread.title },
      ...(thread.pinnedAt !== null && file.asset && describeFile(file).category === "docs"
        ? { pinned: true }
        : {}),
    }));
  });
  const machinesThatAre = (status: Snapshot["status"]) => [
    ...new Set(
      reads.flatMap((read) =>
        read.status === status ? [parseThreadKey(read.id).environmentId] : [],
      ),
    ),
  ];
  const partial = everyKey.length > keys.length || reads.some((read) => read.partial);
  return {
    files,
    /** Whether `files` is every file, rather than what could be read so far. */
    complete:
      !partial &&
      (showFiles || keys.length === 0) &&
      reads.every(({ status }) => status === "ready"),
    partial,
    loading: reads.some(({ status }) => status === "loading"),
    offline: machinesThatAre("offline"),
    unavailable: machinesThatAre("unavailable"),
    retry: () => {
      for (const { snapshot, status } of reads) {
        if (status === "unavailable" || status === "offline")
          registry.refresh(threadFilesAtom(snapshot));
      }
    },
  };
}
