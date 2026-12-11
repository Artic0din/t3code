import type {
  EnvironmentId,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { Atom } from "effect/reactivity";

import type { AtomCommand } from "./runtime.ts";
import {
  type EnvironmentShellState,
  type ShellCommandReceipt,
  shellCommandHistoryInvalidated,
} from "./shell.ts";

type UpdateShell = (thread: OrchestrationV2ThreadShell) => OrchestrationV2ThreadShell;
type RestoreShell = { readonly restore: OrchestrationV2ThreadShell };
type RemoveRow = "archive" | "delete";
const NO_REMOVALS: ReadonlySet<ThreadId> = new Set();

interface PendingThreadUpdate {
  readonly threadId: ThreadId;
  readonly apply: UpdateShell | RestoreShell | RemoveRow;
  sequence?: number;
}

function unarchivedShell(thread: OrchestrationV2ThreadShell): OrchestrationV2ThreadShell {
  return thread.archivedAt === null ? thread : { ...thread, archivedAt: null };
}

function applyThreadUpdates(
  updates: ReadonlyArray<UpdateShell | RestoreShell>,
  thread?: OrchestrationV2ThreadShell,
): OrchestrationV2ThreadShell | undefined {
  for (const update of updates) {
    if (typeof update === "object") {
      thread ??= update.restore;
      if (thread.deletedAt === null) thread = unarchivedShell(thread);
    } else if (thread !== undefined) {
      thread = update(thread);
    }
  }
  return thread;
}

export function createOptimisticThreadLifecycle(
  sourceSnapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>,
  commandHistoryAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentShellState["commandHistory"]>,
) {
  const pendingAtom = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<ReadonlyArray<PendingThreadUpdate>>([]).pipe(Atom.keepAlive),
  );
  const snapshotAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const snapshot = get(sourceSnapshotAtom(environmentId));
      const pending = get(pendingAtom(environmentId));
      if (snapshot === null || pending.length === 0) return snapshot;
      const byThread = new Map<ThreadId, Array<UpdateShell | RestoreShell>>();
      for (const update of pending) {
        if (update.sequence !== undefined && update.sequence <= snapshot.snapshotSequence) continue;
        if (typeof update.apply === "string") continue;
        const updates = byThread.get(update.threadId) ?? [];
        updates.push(update.apply);
        byThread.set(update.threadId, updates);
      }
      if (byThread.size === 0) return snapshot;
      const threads = snapshot.threads.map((thread) => {
        const updates = byThread.get(thread.id);
        if (updates === undefined) return thread;
        byThread.delete(thread.id);
        return applyThreadUpdates(updates, thread) ?? thread;
      });
      for (const updates of byThread.values()) {
        const restored = applyThreadUpdates(updates);
        if (restored !== undefined) threads.push(restored);
      }
      return { ...snapshot, threads };
    }),
  );

  // Until the durable snapshot catches up, an older pending update can still replace what shows.
  const pendingThreadIdsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get): ReadonlySet<ThreadId> =>
        new Set(get(pendingAtom(environmentId)).map((update) => update.threadId)),
    ),
  );

  const pendingRemovalIdsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlySet<ThreadId> => {
      const removals = new Map<ThreadId, RemoveRow>();
      for (const { threadId, apply } of get(pendingAtom(environmentId))) {
        if (removals.get(threadId) === "delete") continue;
        if (typeof apply === "string") removals.set(threadId, apply);
        else if (typeof apply === "object") removals.delete(threadId);
      }
      return removals.size === 0 ? NO_REMOVALS : new Set(removals.keys());
    }),
  );

  function wrap<Input extends { readonly threadId: ThreadId }, E>(
    command: AtomCommand<
      { readonly environmentId: EnvironmentId; readonly input: Input },
      ShellCommandReceipt,
      E
    >,
    apply:
      | RemoveRow
      | {
          readonly unarchive: (target: {
            readonly environmentId: EnvironmentId;
            readonly input: Input;
          }) => OrchestrationV2ThreadShell | undefined;
        }
      | ((
          thread: OrchestrationV2ThreadShell,
          input: Input,
          now: DateTime.Utc,
          accepted: boolean,
        ) => OrchestrationV2ThreadShell),
  ): AtomCommand<
    { readonly environmentId: EnvironmentId; readonly input: Input },
    ShellCommandReceipt["value"],
    E
  > {
    return {
      label: command.label,
      run: (registry, target) =>
        Effect.suspend(() => {
          const now = DateTime.nowUnsafe();
          const pending = pendingAtom(target.environmentId);
          const source = sourceSnapshotAtom(target.environmentId);
          const history = commandHistoryAtom(target.environmentId);
          const snapshot = registry.get(source);
          let latestSequence = snapshot?.snapshotSequence ?? -Infinity;
          let change: PendingThreadUpdate["apply"];
          if (typeof apply === "function") {
            change = (thread) => apply(thread, target.input, now, update.sequence !== undefined);
          } else if (typeof apply === "string") {
            change = apply;
          } else {
            const id = target.input.threadId;
            const shell =
              snapshot?.archivedThreads.find((thread) => thread.id === id) ??
              apply.unarchive(target) ??
              snapshot?.threads.find((thread) => thread.id === id);
            if (shell === undefined || shell.deletedAt !== null) {
              return command.run(registry, target).pipe(Effect.map(({ value }) => value));
            }
            change = { restore: unarchivedShell(shell) };
          }
          const update: PendingThreadUpdate = {
            threadId: target.input.threadId,
            apply: change,
          };
          const remove = () =>
            registry.update(pending, (current) => current.filter((item) => item !== update));
          // Stays applied after the reply until a snapshot at or past its sequence replaces it,
          // or the shell rewinds (a restored backup) past the event log the reply refers to.
          const confirm = ({ value: { sequence }, dispatched }: ShellCommandReceipt) => {
            update.sequence = sequence;
            registry.update(pending, (current) => [...current]);
            const reconcile = () => {
              const snapshot = registry.get(source);
              const currentHistory = registry.get(history);
              const invalidated = shellCommandHistoryInvalidated(dispatched, currentHistory);
              // An empty shell cannot confirm an acknowledged archive, restore, or delete.
              if (snapshot === null && typeof update.apply !== "function" && !invalidated) return;
              if (
                invalidated ||
                snapshot === null ||
                snapshot.snapshotSequence >= sequence ||
                (currentHistory === undefined && snapshot.snapshotSequence < latestSequence)
              ) {
                remove();
                unsubscribeSource();
                unsubscribeHistory();
              } else {
                latestSequence = snapshot.snapshotSequence;
              }
            };
            const unsubscribeSource = registry.subscribe(source, reconcile);
            const unsubscribeHistory = registry.subscribe(history, reconcile);
            reconcile();
          };
          registry.update(pending, (current) => [...current, update]);
          return command.run(registry, target).pipe(
            Effect.onExit((exit) =>
              Effect.sync(() => (Exit.isSuccess(exit) ? confirm(exit.value) : remove())),
            ),
            Effect.map(({ value }) => value),
          );
        }),
    };
  }

  return { snapshotAtom, pendingThreadIdsAtom, pendingRemovalIdsAtom, wrap };
}
