import { useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { ThreadSnapshotLoader } from "@t3tools/client-runtime/state/threads";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "~/connection/runtime";
import { environmentSession } from "~/state/session";
import type { WorkspaceThread } from "../model";
import { describeFile, type SpaceFile } from "./model";
import { distinctSpaceFiles, filesFromThread } from "./spaceInventory";

type SnapshotKey = readonly [thread: string, lastPrompt: string | null, lastFinish: string | null];
type InventoryEntry = readonly [snapshot: string, pinned: boolean];

const requests = Semaphore.makeUnsafe(4);
const noFiles: readonly SpaceFile[] = [];

const threadFilesAtom = Atom.family((key: string) => {
  const [thread] = JSON.parse(key) as SnapshotKey;
  const ref = parseThreadKey(thread);
  return connectionAtomRuntime
    .atom((get) => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(ref.environmentId)),
      );
      if (prepared === null) return Effect.succeed(noFiles);
      return Effect.gen(function* () {
        const loader = yield* ThreadSnapshotLoader;
        const result = yield* requests.withPermit(loader.load(prepared, ref.threadId));
        return result._tag === "present"
          ? filesFromThread(ref, result.snapshot.projection)
          : noFiles;
      });
    })
    .pipe(Atom.setIdleTTL(60_000));
});

const inventoryAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const entries = JSON.parse(key) as readonly InventoryEntry[];
    let loading = false;
    const files = entries.flatMap(([snapshot, pinned]) => {
      const result = get(threadFilesAtom(snapshot));
      loading ||= result.waiting;
      const files = AsyncResult.getOrElse(result, () => noFiles);
      return pinned
        ? files.map((file) =>
            file.asset && describeFile(file).category === "docs" ? { ...file, pinned } : file,
          )
        : files;
    });
    return { files: distinctSpaceFiles(files), loading };
  }),
);

export function useSpaceInventory(threads: readonly WorkspaceThread[]) {
  // Only refresh the bounded snapshot of a chat that received a prompt or finished a turn.
  const entries = threads
    .flatMap(({ ref, thread }): InventoryEntry[] => {
      const shell = thread.source;
      if (shell.latestRunId === null && shell.latestUserMessageAt === null) return [];
      const lastPrompt = shell.latestUserMessageAt
        ? DateTime.formatIso(shell.latestUserMessageAt)
        : null;
      const lastFinish = shell.latestRunCompletedAt
        ? DateTime.formatIso(shell.latestRunCompletedAt)
        : null;
      const snapshot = JSON.stringify([
        threadKey(ref),
        lastPrompt,
        lastFinish,
      ] satisfies SnapshotKey);
      return [[snapshot, thread.pinnedAt !== null]];
    })
    .sort(([left], [right]) => left.localeCompare(right));
  return useAtomValue(inventoryAtom(JSON.stringify(entries)));
}
