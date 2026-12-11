import {
  CommandId,
  type EnvironmentId,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
  type ThreadId,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { Atom, type AtomRegistry } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import type { EnvironmentSupervisor } from "../connection/supervisor.ts";
import {
  type DeleteThreadInput,
  type ThreadCommandInput,
  archiveThread,
  deleteThread,
  resendAfterSocketLoss,
  unarchiveThread,
} from "../operations/commands.ts";
import { EnvironmentRpcUnavailableError, isLostTransportCause } from "../rpc/client.ts";
import {
  type AtomCommandConcurrency,
  type AtomCommandScheduler,
  createAtomCommandScheduler,
  createEnvironmentCommand,
} from "./runtime.ts";
import {
  type EnvironmentShellState,
  type ShellCommandReceipt,
  shellCommandHistoryInvalidated,
} from "./shell.ts";

type Removal = "archive" | "delete";
interface Target<Input extends ThreadCommandInput = ThreadCommandInput> {
  readonly environmentId: EnvironmentId;
  readonly input: Input;
}

interface PendingRow {
  readonly threadId: ThreadId;
  readonly change: Removal | { readonly restore: OrchestrationV2ThreadShell };
  sequence?: number;
}

type ReadArchivedShell = (
  environmentId: EnvironmentId,
  threadId: ThreadId,
) => OrchestrationV2ThreadShell | undefined;

const NO_REMOVALS: ReadonlySet<ThreadId> = new Set();
const isUnavailable = Schema.is(EnvironmentRpcUnavailableError);

/**
 * A lost connection leaves the outcome unknown, so the next try must carry the same command ID:
 * the server answers an ID it already ran from its receipt. A refusal is final for its ID.
 */
const outcomeUnknown = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) &&
  (isLostTransportCause(exit.cause) ||
    exit.cause.reasons.some((reason) => reason._tag === "Fail" && isUnavailable(reason.error)));

/**
 * Archives, deletes and unarchives a thread's row at once, puts it back when the server refuses,
 * and finds the true outcome when the reply is lost. Everything else passes through.
 */
export function withThreadRemovals<
  R,
  E,
  Stock extends {
    readonly snapshotAtom: (
      environmentId: EnvironmentId,
    ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>;
    readonly pendingThreadIdsAtom: (
      environmentId: EnvironmentId,
    ) => Atom.Atom<ReadonlySet<ThreadId>>;
    readonly rowActionsAtom: (environmentId: EnvironmentId) => Atom.Writable<number>;
  },
>(
  deps: {
    readonly runtime: Atom.AtomRuntime<EnvironmentRegistry | SecureRandom.SecureRandom | R, E>;
    readonly scheduler: AtomCommandScheduler;
    readonly concurrency: AtomCommandConcurrency<{
      readonly environmentId: EnvironmentId;
      readonly input: { readonly threadId: ThreadId };
    }>;
    readonly withShellReceipt: <I, A, E2, R2>(
      execute: (input: I) => Effect.Effect<A, E2, R2>,
    ) => (
      input: I,
      registry: AtomRegistry.AtomRegistry,
      environmentId: EnvironmentId,
    ) => Effect.Effect<
      { readonly value: A; readonly dispatched: ShellCommandReceipt["dispatched"] },
      E2,
      R2
    >;
    readonly commandHistoryAtom: (
      environmentId: EnvironmentId,
    ) => Atom.Atom<EnvironmentShellState["commandHistory"]>;
  },
  stock: Stock,
) {
  const keyOf = (environmentId: EnvironmentId, threadId: ThreadId) =>
    JSON.stringify([environmentId, threadId]);
  const idKey = (action: string, key: string) => `${action}:${key}`;
  /** IDs of removals whose outcome is not known, by action and thread. */
  const openIds = new Map<string, CommandId>();
  /** Bumped by an unarchive, so a removal asked for after it never joins one from before it. */
  const unarchives = new Map<string, number>();
  /** The rows this client archived, to show them again before the server lists them. */
  const archivedHere = new Map<string, OrchestrationV2ThreadShell>();
  const archivedElsewhere: { read: ReadArchivedShell } = { read: () => undefined };
  const flights = createAtomCommandScheduler();

  const pendingAtom = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<ReadonlyArray<PendingRow>>([]).pipe(Atom.keepAlive),
  );

  const snapshotAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const snapshot = get(stock.snapshotAtom(environmentId));
      const restored = new Map<ThreadId, OrchestrationV2ThreadShell>();
      if (snapshot === null) return snapshot;
      for (const { threadId, change, sequence } of get(pendingAtom(environmentId))) {
        if (sequence !== undefined && sequence <= snapshot.snapshotSequence) continue;
        if (typeof change !== "string") restored.set(threadId, change.restore);
      }
      if (restored.size === 0) return snapshot;
      const threads = snapshot.threads.map((thread) =>
        restored.delete(thread.id) && thread.deletedAt === null && thread.archivedAt !== null
          ? { ...thread, archivedAt: null }
          : thread,
      );
      return { ...snapshot, threads: [...threads, ...restored.values()] };
    }),
  );

  const pendingRemovalIdsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlySet<ThreadId> => {
      const removals = new Map<ThreadId, Removal>();
      for (const { threadId, change } of get(pendingAtom(environmentId))) {
        if (removals.get(threadId) === "delete") continue;
        if (typeof change === "string") removals.set(threadId, change);
        else removals.delete(threadId);
      }
      return removals.size === 0 ? NO_REMOVALS : new Set(removals.keys());
    }),
  );

  const pendingThreadIdsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlySet<ThreadId> => {
      const updates = get(stock.pendingThreadIdsAtom(environmentId));
      const rows = get(pendingAtom(environmentId));
      return rows.length === 0
        ? updates
        : new Set([...updates, ...rows.map(({ threadId }) => threadId)]);
    }),
  );

  /** Drops an archive's open ID once the thread leaves the list: whatever happened, it landed. */
  function forgetOnceGone(registry: AtomRegistry.AtomRegistry, target: Target, openKey: string) {
    const source = stock.snapshotAtom(target.environmentId);
    const id = openIds.get(openKey);
    const check = () => {
      const snapshot = registry.get(source);
      const gone =
        snapshot !== null && !snapshot.threads.some(({ id }) => id === target.input.threadId);
      if (gone && openIds.get(openKey) === id) openIds.delete(openKey);
      if (openIds.get(openKey) !== id) unsubscribe();
    };
    const unsubscribe = registry.subscribe(source, check);
    check();
  }

  function removal(action: Removal) {
    const send: (
      input: ThreadCommandInput,
    ) => Effect.Effect<
      Effect.Success<ReturnType<typeof archiveThread>>,
      Effect.Error<ReturnType<typeof archiveThread>>,
      EnvironmentSupervisor | SecureRandom.SecureRandom
    > = action === "archive" ? archiveThread : deleteThread;
    const sendUntilAnswered = deps.withShellReceipt((input: ThreadCommandInput) =>
      resendAfterSocketLoss(send(input)),
    );
    return createEnvironmentCommand(deps.runtime, {
      label: `environment-data:commands:thread:${action}`,
      execute: Effect.fnUntraced(function* (
        input: ThreadCommandInput,
        registry: AtomRegistry.AtomRegistry,
        environmentId: EnvironmentId,
      ) {
        const openKey = idKey(action, keyOf(environmentId, input.threadId));
        const random = yield* SecureRandom.SecureRandom;
        const commandId =
          input.commandId ?? openIds.get(openKey) ?? CommandId.make(yield* random.uuidV4());
        openIds.set(openKey, commandId);
        return yield* sendUntilAnswered({ ...input, commandId }, registry, environmentId).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (!outcomeUnknown(exit)) openIds.delete(openKey);
              // Archived threads are not listed, so a missing one may not be deleted yet.
              else if (action === "archive")
                forgetOnceGone(registry, { environmentId, input }, openKey);
            }),
          ),
        );
      }),
      scheduler: deps.scheduler,
      concurrency: deps.concurrency,
    });
  }

  const sendUnarchive = createEnvironmentCommand(deps.runtime, {
    label: "environment-data:commands:thread:unarchive",
    execute: deps.withShellReceipt(unarchiveThread),
    scheduler: deps.scheduler,
    concurrency: deps.concurrency,
  });

  /** Shows the change until the reply's own snapshot replaces it, or the command fails. */
  const showing = <E2>(
    registry: AtomRegistry.AtomRegistry,
    { environmentId, input: { threadId } }: Target,
    change: PendingRow["change"] | undefined,
    command: Effect.Effect<ShellCommandReceipt, E2>,
  ) =>
    Effect.suspend(() => {
      registry.update(stock.rowActionsAtom(environmentId), (count) => count + 1);
      const value = Effect.map(({ value }: ShellCommandReceipt) => value);
      if (change === undefined) return value(command);
      const pending = pendingAtom(environmentId);
      const source = stock.snapshotAtom(environmentId);
      const history = deps.commandHistoryAtom(environmentId);
      let latestSequence = registry.get(source)?.snapshotSequence ?? -Infinity;
      const row: PendingRow = { threadId, change };
      const remove = () =>
        registry.update(pending, (current) => current.filter((item) => item !== row));
      const confirm = ({ value: { sequence }, dispatched }: ShellCommandReceipt) => {
        row.sequence = sequence;
        registry.update(pending, (current) => [...current]);
        const reconcile = () => {
          const snapshot = registry.get(source);
          const currentHistory = registry.get(history);
          const invalidated = shellCommandHistoryInvalidated(dispatched, currentHistory);
          // An empty shell cannot confirm anything.
          if (snapshot === null && !invalidated) return;
          if (
            snapshot === null ||
            invalidated ||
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
      registry.update(pending, (current) => [...current, row]);
      return command.pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => (Exit.isSuccess(exit) ? confirm(exit.value) : remove())),
        ),
        value,
      );
    });

  function hide(action: Removal) {
    const command = removal(action);
    return {
      label: command.label,
      // A second press while the first is out waits for it instead of sending another.
      run: (registry: AtomRegistry.AtomRegistry, target: Target) =>
        flights.schedule(
          registry,
          {
            mode: "singleFlight" as const,
            key: ({ environmentId, input }: Target) => {
              const key = keyOf(environmentId, input.threadId);
              return `${idKey(action, key)}:${unarchives.get(key) ?? 0}`;
            },
          },
          target,
          Effect.suspend(() => {
            const key = keyOf(target.environmentId, target.input.threadId);
            const shell = registry
              .get(snapshotAtom(target.environmentId))
              ?.threads.find(({ id }) => id === target.input.threadId);
            if (action === "archive" && shell !== undefined) archivedHere.set(key, shell);
            return showing(registry, target, action, command.run(registry, target)).pipe(
              Effect.tap(() => Effect.sync(() => action === "delete" && archivedHere.delete(key))),
            );
          }),
        ),
    };
  }

  const hideDeleted = hide("delete");
  const deleteUnused = createEnvironmentCommand(deps.runtime, {
    label: hideDeleted.label,
    execute: deps.withShellReceipt(deleteThread),
    scheduler: deps.scheduler,
    concurrency: deps.concurrency,
  });

  return {
    ...stock,
    archive: hide("archive"),
    delete: {
      label: hideDeleted.label,
      // The server may keep a thread that turns out to be in use, so it stays until it answers.
      run: (registry: AtomRegistry.AtomRegistry, target: Target<DeleteThreadInput>) =>
        target.input.onlyIfUnused === true
          ? showing(registry, target, undefined, deleteUnused.run(registry, target))
          : hideDeleted.run(registry, target),
    },
    unarchive: {
      label: sendUnarchive.label,
      run: (registry: AtomRegistry.AtomRegistry, target: Target) =>
        Effect.suspend(() => {
          const {
            environmentId,
            input: { threadId },
          } = target;
          const key = keyOf(environmentId, threadId);
          unarchives.set(key, (unarchives.get(key) ?? 0) + 1);
          const snapshot = registry.get(stock.snapshotAtom(environmentId));
          const shell =
            snapshot?.archivedThreads.find(({ id }) => id === threadId) ??
            archivedHere.get(key) ??
            archivedElsewhere.read(environmentId, threadId) ??
            snapshot?.threads.find(({ id }) => id === threadId);
          return showing(
            registry,
            target,
            shell === undefined || shell.deletedAt !== null
              ? undefined
              : { restore: { ...shell, archivedAt: null } },
            sendUnarchive.run(registry, target),
          ).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                archivedHere.delete(key);
                openIds.delete(idKey("archive", key));
              }),
            ),
          );
        }),
    },
    snapshotAtom,
    pendingThreadIdsAtom,
    pendingRemovalIdsAtom,
    /** Where to look for the rows of threads archived before this client started. */
    readArchivedShellsFrom: (read: ReadArchivedShell) => {
      archivedElsewhere.read = read;
    },
  };
}
