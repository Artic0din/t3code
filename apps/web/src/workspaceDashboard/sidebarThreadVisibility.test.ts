import { describe, expect, it } from "@effect/vitest";
import {
  BearerConnectionTarget,
  EnvironmentRegistry,
  EnvironmentSupervisor,
} from "@t3tools/client-runtime/connection";
import type { RpcSession } from "@t3tools/client-runtime/rpc";
import {
  EnvironmentId,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2Command,
  type OrchestrationV2ShellSnapshot,
} from "@t3tools/contracts";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentShellState } from "@t3tools/client-runtime/state/shell";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import {
  createThreadEnvironmentAtoms,
  createEnvironmentThreadShellAtoms,
} from "@t3tools/client-runtime/state/threads";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { RpcClientError } from "effect/rpc";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { hidePendingSidebarRemovals } from "./sidebarThreadVisibility";

const ENVIRONMENT_ID = EnvironmentId.make("remote");
const THREAD_ID = ThreadId.make("thread");
const NOW = DateTime.makeUnsafe("2026-09-12T10:00:00.000Z");
const SNAPSHOT: OrchestrationV2ShellSnapshot = {
  snapshotSequence: 1,
  schemaVersion: 2,
  archivedThreads: [],
  projects: [],
  threads: [
    {
      id: THREAD_ID,
      projectId: ProjectId.make("project"),
      title: "Remote thread",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: ProviderInstanceId.make("codex"),
      lineage: { rootThreadId: THREAD_ID, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      activeProviderThreadId: null,
      latestRunId: null,
      activeRunId: null,
      status: "idle",
      pendingRuntimeRequest: null,
      latestVisibleMessage: null,
      itemCount: 0,
      visibleItemCount: 0,
      deletedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      pullRequests: [],
      latestUserMessageAt: null,
      hasActionableProposedPlan: false,
    },
  ],
};

const lostReply = () =>
  new RpcClientError.RpcClientError({
    reason: new RpcClientError.RpcClientDefect({ message: "Socket closed", cause: "closed" }),
  });

const makeHarness = Effect.fn("TestSidebarVisibility.makeHarness")(function* () {
  const requests = yield* Queue.unbounded<{
    command: OrchestrationV2Command;
    reply: Deferred.Deferred<{ sequence: number }, Error>;
  }>();
  const newSession = () =>
    Option.some({
      client: {
        [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
          Effect.gen(function* () {
            const reply = yield* Deferred.make<{ sequence: number }, Error>();
            yield* Queue.offer(requests, { command, reply });
            return yield* Deferred.await(reply);
          }),
      },
    } as unknown as RpcSession);
  const session = yield* SubscriptionRef.make(newSession());
  const state = yield* SubscriptionRef.make({ phase: "connected" });
  let seed = 0;
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: new BearerConnectionTarget({
      environmentId: ENVIRONMENT_ID,
      label: "Test",
      connectionId: "test",
    }),
    session,
    state,
  } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
        run: (_environmentId, effect) =>
          Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      } as EnvironmentRegistry.EnvironmentRegistry["Service"]),
      Layer.succeed(
        SecureRandom.SecureRandom,
        SecureRandom.make((size) => new Uint8Array(size).fill(++seed)),
      ),
    ),
  );
  const snapshotAtom = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<OrchestrationV2ShellSnapshot | null>(SNAPSHOT),
  );
  const commands = createThreadEnvironmentAtoms(
    runtime,
    snapshotAtom,
    () => Atom.make("live" as const),
    () => Atom.make<EnvironmentShellState["commandHistory"]>(undefined),
  );
  const registry = AtomRegistry.make();
  yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
  const visibleAtom = commands.snapshotAtom(ENVIRONMENT_ID);
  registry.mount(visibleAtom);
  return {
    registry,
    commands,
    snapshotAtom,
    visibleAtom,
    requests,
    reconnect: SubscriptionRef.set(session, newSession()),
    stopTrying: SubscriptionRef.set(state, { phase: "available" }),
    tryAgain: SubscriptionRef.set(state, { phase: "connected" }),
  };
});

describe("thread visibility in the sidebar", () => {
  const actions = ["archive", "delete"] as const;
  const target = { environmentId: ENVIRONMENT_ID, input: { threadId: THREAD_ID } };

  const targetRef = { environmentId: ENVIRONMENT_ID, threadId: THREAD_ID };

  const removalKeys = (
    h: Effect.Success<ReturnType<typeof makeHarness>>,
    environments = [ENVIRONMENT_ID],
  ) =>
    new Set(
      environments.flatMap((environmentId) =>
        [...h.registry.get(h.commands.pendingRemovalIdsAtom(environmentId))].map((threadId) =>
          threadKey({ environmentId, threadId }),
        ),
      ),
    );

  const listedThreadIds = (h: Effect.Success<ReturnType<typeof makeHarness>>) =>
    filterVisibleThreadListThreads(
      hidePendingSidebarRemovals(
        (h.registry.get(h.visibleAtom)?.threads ?? []).map((thread) =>
          presentThreadShell(ENVIRONMENT_ID, thread),
        ),
        {},
        removalKeys(h),
      ),
      {},
    ).map((thread) => thread.id);

  it.effect.each(actions)(
    "hides the row while %s is pending and restores it on refusal",
    (action) =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const pending = h.commands.pendingThreadIdsAtom(ENVIRONMENT_ID);
        const otherId = ThreadId.make("other");
        const thread = SNAPSHOT.threads[0]!;
        h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), {
          ...SNAPSHOT,
          threads: [
            thread,
            { ...thread, id: otherId, lineage: { ...thread.lineage, rootThreadId: otherId } },
          ],
        });
        expect(listedThreadIds(h)).toEqual([THREAD_ID, otherId]);

        const result = yield* Effect.forkChild(
          Effect.exit(h.commands[action].run(h.registry, target)),
        );
        const request = yield* Queue.take(h.requests);
        expect(request.command).toMatchObject({ type: `thread.${action}`, threadId: THREAD_ID });
        expect(listedThreadIds(h)).toEqual([otherId]);
        expect(h.registry.get(h.visibleAtom)?.threads[0]).toBe(thread);

        yield* Deferred.fail(request.reply, new Error("Remote refused to remove the thread"));
        expect((yield* Fiber.join(result))._tag).toBe("Failure");
        expect(listedThreadIds(h)).toEqual([THREAD_ID, otherId]);
        expect(h.registry.get(pending).size).toBe(0);
      }),
  );

  it.effect.each(actions)(
    "%s hides only the target when it has a delegated task and a departed handoff copy",
    (action) =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const otherEnvironment = EnvironmentId.make("other-machine");
        const environments = [ENVIRONMENT_ID, otherEnvironment];
        const parent = SNAPSHOT.threads[0]!;
        h.registry.mount(h.snapshotAtom(otherEnvironment));
        h.registry.set(h.snapshotAtom(otherEnvironment), {
          ...SNAPSHOT,
          threads: [
            { ...parent, title: "Same id on another machine" },
            {
              ...parent,
              id: ThreadId.make("task"),
              title: "Delegated task",
              delegatedFrom: { ...targetRef, title: parent.title },
            },
            {
              ...parent,
              id: ThreadId.make("old-copy"),
              title: "Departed copy",
              handoff: { ...targetRef, state: "departed", handoffId: "move", label: "Remote" },
            },
          ],
        });
        const shells = createEnvironmentThreadShellAtoms({
          snapshotAtom: h.commands.snapshotAtom,
          shellStateAtom: () => Atom.make({ status: "live" as const, removedAt: new Map() }),
          threadFamilyAtom: () => Atom.make(AsyncResult.initial()),
          catalogValueAtom: Atom.make({
            isReady: true,
            entries: new Map(
              environments.map((environmentId) => [
                environmentId,
                {
                  target: new BearerConnectionTarget({
                    environmentId,
                    label: "Test",
                    connectionId: "test",
                  }),
                  profile: Option.none(),
                  enabled: true,
                },
              ]),
            ),
          }),
          connectionPhaseAtom: () => Atom.make("connected" as const),
          threadGroupsEnabledAtom: () => Atom.make(true),
          hiddenThreadTagsAtom: () => Atom.make(null),
        });
        h.registry.mount(shells.quietThreadShellsAtom);
        h.registry.mount(shells.delegatedUnderParentAtom);
        const rows = () => {
          const scope = { delegatedUnderParent: h.registry.get(shells.delegatedUnderParentAtom) };
          const candidates = hidePendingSidebarRemovals(
            h.registry.get(shells.quietThreadShellsAtom),
            scope,
            removalKeys(h, environments),
          );
          return filterVisibleThreadListThreads(candidates, scope).map((thread) => thread.title);
        };
        const before = [parent.title, "Same id on another machine"];
        expect(rows()).toEqual(before);
        const result = yield* Effect.forkChild(
          Effect.exit(h.commands[action].run(h.registry, target)),
        );
        const request = yield* Queue.take(h.requests);
        expect(rows()).toEqual(["Same id on another machine"]);
        yield* Deferred.fail(request.reply, new Error("Refused"));
        expect((yield* Fiber.join(result))._tag).toBe("Failure");
        expect(rows()).toEqual(before);

        const retry = yield* Effect.forkChild(h.commands[action].run(h.registry, target));
        const accepted = yield* Queue.take(h.requests);
        yield* Deferred.succeed(accepted.reply, { sequence: 3 });
        yield* Fiber.join(retry);
        h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), { ...SNAPSHOT, snapshotSequence: 2 });
        expect(rows()).toEqual(["Same id on another machine"]);
        h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), {
          ...SNAPSHOT,
          snapshotSequence: 3,
          threads: [],
        });
        expect(rows()).toEqual(["Same id on another machine", "Delegated task", "Departed copy"]);
      }),
  );

  it.effect.each(actions)("keeps the row hidden after %s until the shell catches up", (action) =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const source = h.snapshotAtom(ENVIRONMENT_ID);
      const pending = h.commands.pendingThreadIdsAtom(ENVIRONMENT_ID);
      const rowActions = h.commands.rowActionsAtom(ENVIRONMENT_ID);
      const before = h.registry.get(rowActions);

      const result = yield* Effect.forkChild(h.commands[action].run(h.registry, target));
      const request = yield* Queue.take(h.requests);
      expect(h.registry.get(rowActions)).toBe(before + 1);
      yield* Deferred.succeed(request.reply, { sequence: 3 });
      expect(yield* Fiber.join(result)).toEqual({ sequence: 3 });

      expect(listedThreadIds(h)).toEqual([]);
      expect(h.registry.get(source)).toBe(SNAPSHOT);
      h.registry.set(source, null);
      expect(removalKeys(h)).toEqual(new Set([threadKey(targetRef)]));
      h.registry.set(source, { ...SNAPSHOT, snapshotSequence: 2 });
      expect(listedThreadIds(h)).toEqual([]);
      expect(h.registry.get(pending)).toEqual(new Set([THREAD_ID]));

      const confirmed = { ...SNAPSHOT, snapshotSequence: 3, threads: [] };
      h.registry.set(source, confirmed);
      expect(listedThreadIds(h)).toEqual([]);
      expect(h.registry.get(h.visibleAtom)).toBe(confirmed);
      expect(h.registry.get(pending).size).toBe(0);
      expect(h.registry.get(rowActions)).toBe(before + 1);
    }),
  );

  it.effect.each(actions)("follows the live shell when the %s reply is lost", (action) =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const result = yield* Effect.forkChild(
        Effect.exit(h.commands[action].run(h.registry, target)),
      );
      const request = yield* Queue.take(h.requests);
      expect(listedThreadIds(h)).toEqual([]);

      const committed = { ...SNAPSHOT, snapshotSequence: 2, threads: [] };
      h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), committed);
      yield* Deferred.fail(request.reply, new Error("Connection closed before the reply"));
      expect((yield* Fiber.join(result))._tag).toBe("Failure");

      expect(h.registry.get(h.visibleAtom)).toBe(committed);
      expect(listedThreadIds(h)).toEqual([]);
      expect(removalKeys(h).size).toBe(0);
    }),
  );

  it.effect("keeps an onlyIfUnused delete visible until server reconciliation", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const source = h.snapshotAtom(ENVIRONMENT_ID);
      const pending = h.commands.pendingThreadIdsAtom(ENVIRONMENT_ID);
      const rowActions = h.commands.rowActionsAtom(ENVIRONMENT_ID);
      const before = h.registry.get(rowActions);
      const result = yield* Effect.forkChild(
        h.commands.delete.run(h.registry, {
          ...target,
          input: { ...target.input, onlyIfUnused: true },
        }),
      );
      const request = yield* Queue.take(h.requests);
      expect(request.command).toMatchObject({
        type: "thread.delete",
        threadId: THREAD_ID,
        onlyIfUnused: true,
      });
      expect(listedThreadIds(h)).toEqual([THREAD_ID]);
      expect(h.registry.get(pending).size).toBe(0);
      expect(h.registry.get(rowActions)).toBe(before + 1);

      yield* Deferred.succeed(request.reply, { sequence: 2 });
      expect(yield* Fiber.join(result)).toEqual({ sequence: 2 });
      expect(listedThreadIds(h)).toEqual([THREAD_ID]);
      expect(h.registry.get(pending).size).toBe(0);

      h.registry.set(source, { ...SNAPSHOT, snapshotSequence: 2, threads: [] });
      expect(listedThreadIds(h)).toEqual([]);
    }),
  );

  it.effect.each(["archive snapshot", "scoped archive row"] as const)(
    "restores a row from the %s before the reply and replaces it with the live row",
    (sourceKind) =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const source = h.snapshotAtom(ENVIRONMENT_ID);
        const otherId = ThreadId.make("other");
        const original = SNAPSHOT.threads[0]!;
        const other = {
          ...original,
          id: otherId,
          lineage: { ...original.lineage, rootThreadId: otherId },
        };
        const archived = { ...original, title: "Archived title", archivedAt: NOW };
        const oldSnapshot = {
          ...SNAPSHOT,
          threads: [other],
          archivedThreads: sourceKind === "archive snapshot" ? [archived] : [],
        };
        h.registry.set(source, oldSnapshot);
        if (sourceKind === "scoped archive row") {
          h.commands.readArchivedShellsFrom((environmentId, threadId) =>
            environmentId === ENVIRONMENT_ID && threadId === THREAD_ID ? archived : undefined,
          );
        }
        expect(listedThreadIds(h)).toEqual([otherId]);

        const restoring = yield* Effect.forkChild(
          h.commands.unarchive.run(h.registry, {
            ...target,
            input: {
              ...target.input,
            },
          }),
        );
        const request = yield* Queue.take(h.requests);
        expect(request.command).toEqual({
          type: "thread.unarchive",
          threadId: THREAD_ID,
          commandId: expect.any(String),
        });
        expect(listedThreadIds(h)).toEqual([otherId, THREAD_ID]);
        expect(h.registry.get(h.visibleAtom)?.threads[0]).toBe(other);
        expect(h.registry.get(h.visibleAtom)?.threads[1]).toEqual({
          ...archived,
          archivedAt: null,
        });

        yield* Deferred.succeed(request.reply, { sequence: 4 });
        expect(yield* Fiber.join(restoring)).toEqual({ sequence: 4 });
        expect(listedThreadIds(h)).toEqual([otherId, THREAD_ID]);
        h.registry.set(source, null);
        h.registry.set(source, { ...oldSnapshot, snapshotSequence: 3, archivedThreads: [] });
        expect(listedThreadIds(h)).toEqual([otherId, THREAD_ID]);

        const live = { ...archived, archivedAt: null, title: "Live title" };
        const confirmed = { ...SNAPSHOT, snapshotSequence: 4, threads: [other, live] };
        h.registry.set(source, confirmed);
        expect(h.registry.get(h.visibleAtom)).toBe(confirmed);
        h.registry.set(source, { ...oldSnapshot, snapshotSequence: 5 });
        expect(listedThreadIds(h)).toEqual([otherId]);
      }),
  );

  it.effect.each(actions)("preserves the earlier %s if the restore is refused", (action) =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const source = h.snapshotAtom(ENVIRONMENT_ID);
      const removing = yield* Effect.forkChild(h.commands[action].run(h.registry, target));
      const removal = yield* Queue.take(h.requests);
      expect(listedThreadIds(h)).toEqual([]);

      const restoring = yield* Effect.forkChild(
        Effect.exit(h.commands.unarchive.run(h.registry, target)),
        { startImmediately: true },
      );
      const pendingRows = action === "archive" ? [THREAD_ID] : [];
      expect(listedThreadIds(h)).toEqual(pendingRows);
      yield* Deferred.succeed(removal.reply, { sequence: 2 });
      yield* Fiber.join(removing);
      const restore = yield* Queue.take(h.requests);
      expect(restore.command.type).toBe("thread.unarchive");
      expect(listedThreadIds(h)).toEqual(pendingRows);

      yield* Deferred.fail(restore.reply, new Error("Restore refused"));
      expect((yield* Fiber.join(restoring))._tag).toBe("Failure");
      expect(listedThreadIds(h)).toEqual([]);
      expect(h.registry.get(h.visibleAtom)).toBe(SNAPSHOT);
      h.registry.set(source, { ...SNAPSHOT, snapshotSequence: 2, threads: [] });
      expect(listedThreadIds(h)).toEqual([]);
    }),
  );

  it.effect("keeps a newer archive in effect until it fails", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const archived = { ...SNAPSHOT.threads[0]!, archivedAt: NOW };
      h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), { ...SNAPSHOT, threads: [] });
      h.commands.readArchivedShellsFrom(() => archived);
      const restoring = yield* Effect.forkChild(
        h.commands.unarchive.run(h.registry, {
          ...target,
          input: target.input,
        }),
      );
      const restore = yield* Queue.take(h.requests);
      expect(listedThreadIds(h)).toEqual([THREAD_ID]);

      const archiving = yield* Effect.forkChild(
        Effect.exit(h.commands.archive.run(h.registry, target)),
        { startImmediately: true },
      );
      expect(listedThreadIds(h)).toEqual([]);
      yield* Deferred.succeed(restore.reply, { sequence: 2 });
      yield* Fiber.join(restoring);
      const archive = yield* Queue.take(h.requests);
      expect(listedThreadIds(h)).toEqual([]);

      yield* Deferred.fail(archive.reply, new Error("Archive refused"));
      expect((yield* Fiber.join(archiving))._tag).toBe("Failure");
      expect(listedThreadIds(h)).toEqual([THREAD_ID]);
    }),
  );

  it.effect("waits for the real row when nothing knows the archived thread", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const source = h.snapshotAtom(ENVIRONMENT_ID);
      h.registry.set(source, { ...SNAPSHOT, threads: [] });
      const restoring = yield* Effect.forkChild(h.commands.unarchive.run(h.registry, target));
      const restore = yield* Queue.take(h.requests);
      expect(listedThreadIds(h)).toEqual([]);
      yield* Deferred.succeed(restore.reply, { sequence: 2 });
      yield* Fiber.join(restoring);
      expect(listedThreadIds(h)).toEqual([]);

      h.registry.set(source, { ...SNAPSHOT, snapshotSequence: 2 });
      expect(listedThreadIds(h)).toEqual([THREAD_ID]);
    }),
  );

  it.effect("puts an archived row back the moment Undo is pressed", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const source = h.snapshotAtom(ENVIRONMENT_ID);
      const archiving = yield* Effect.forkChild(h.commands.archive.run(h.registry, target));
      const archive = yield* Queue.take(h.requests);
      yield* Deferred.succeed(archive.reply, { sequence: 2 });
      yield* Fiber.join(archiving);
      h.registry.set(source, { ...SNAPSHOT, snapshotSequence: 2, threads: [] });
      expect(listedThreadIds(h)).toEqual([]);

      const restoring = yield* Effect.forkChild(
        Effect.exit(h.commands.unarchive.run(h.registry, target)),
      );
      const restore = yield* Queue.take(h.requests);
      expect(listedThreadIds(h)).toEqual([THREAD_ID]);
      yield* Deferred.fail(restore.reply, new Error("Refused"));
      yield* Fiber.join(restoring);
      expect(listedThreadIds(h)).toEqual([]);
    }),
  );

  it.effect.each(actions)("%s finds out what happened when the reply is lost", (action) =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const result = yield* Effect.forkChild(h.commands[action].run(h.registry, target));
      const first = yield* Queue.take(h.requests);
      yield* Deferred.fail(first.reply, lostReply());
      yield* Effect.yieldNow;
      expect(listedThreadIds(h)).toEqual([]);

      // The server ran it, so the list it sends on reconnecting no longer has the thread.
      h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), {
        ...SNAPSHOT,
        snapshotSequence: 2,
        threads: [],
      });
      yield* h.reconnect;
      const second = yield* Queue.take(h.requests);
      expect(second.command).toEqual(first.command);
      yield* Deferred.succeed(second.reply, { sequence: 2 });
      expect(yield* Fiber.join(result)).toEqual({ sequence: 2 });
      expect(listedThreadIds(h)).toEqual([]);
      expect(removalKeys(h).size).toBe(0);
    }),
  );

  it.effect.each(actions)("%s can be tried again under the same ID once it gives up", (action) =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const ids: string[] = [];
      const attempt = Effect.fnUntraced(function* (outcome: Error | { sequence: number }) {
        const result = yield* Effect.forkChild(
          Effect.exit(h.commands[action].run(h.registry, target)),
        );
        const request = yield* Queue.take(h.requests);
        ids.push(request.command.commandId);
        expect(listedThreadIds(h)).toEqual([]);
        yield* outcome instanceof Error
          ? Deferred.fail(request.reply, outcome)
          : Deferred.succeed(request.reply, outcome);
        return (yield* Fiber.join(result))._tag;
      });

      yield* h.stopTrying;
      expect(yield* attempt(lostReply())).toBe("Failure");
      expect(listedThreadIds(h)).toEqual([THREAD_ID]);

      yield* h.tryAgain;
      expect(yield* attempt(new Error("The thread is busy"))).toBe("Failure");
      expect(listedThreadIds(h)).toEqual([THREAD_ID]);

      expect(yield* attempt({ sequence: 2 })).toBe("Success");
      expect(listedThreadIds(h)).toEqual([]);
      // The refusal settled the first ID; sending it again would only be refused again.
      expect(ids[1]).toBe(ids[0]);
      expect(ids[2]).not.toBe(ids[0]);
    }),
  );

  it.effect("keeps the delete's ID for a chat that was already archived", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), { ...SNAPSHOT, threads: [] });
      yield* h.stopTrying;
      const lost = yield* Effect.forkChild(Effect.exit(h.commands.delete.run(h.registry, target)));
      const first = yield* Queue.take(h.requests);
      yield* Deferred.fail(first.reply, lostReply());
      expect((yield* Fiber.join(lost))._tag).toBe("Failure");

      // Other chats come and go while the outcome is unknown.
      h.registry.set(h.snapshotAtom(ENVIRONMENT_ID), {
        ...SNAPSHOT,
        snapshotSequence: 2,
        threads: [],
      });
      yield* h.tryAgain;
      const again = yield* Effect.forkChild(Effect.exit(h.commands.delete.run(h.registry, target)));
      const second = yield* Queue.take(h.requests);
      expect(second.command).toEqual(first.command);
      yield* Deferred.fail(second.reply, new Error("The thread is busy"));
      yield* Fiber.join(again);

      // The refusal was its receipt.
      const last = yield* Effect.forkChild(h.commands.delete.run(h.registry, target));
      const third = yield* Queue.take(h.requests);
      expect(third.command.commandId).not.toBe(first.command.commandId);
      yield* Deferred.succeed(third.reply, { sequence: 3 });
      yield* Fiber.join(last);
    }),
  );

  it.effect.each(actions)("%s is sent once however often it is pressed", (action) =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const presses = yield* Effect.forkChild(
        Effect.all(
          [h.commands[action].run(h.registry, target), h.commands[action].run(h.registry, target)],
          { concurrency: "unbounded" },
        ),
      );
      const request = yield* Queue.take(h.requests);
      yield* Deferred.succeed(request.reply, { sequence: 2 });
      expect(yield* Fiber.join(presses)).toEqual([{ sequence: 2 }, { sequence: 2 }]);
      expect(yield* Queue.size(h.requests)).toBe(0);
    }),
  );

  it.effect("archives again under a new ID after the thread came back", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const source = h.snapshotAtom(ENVIRONMENT_ID);
      yield* h.stopTrying;
      const lost = yield* Effect.forkChild(Effect.exit(h.commands.archive.run(h.registry, target)));
      const first = yield* Queue.take(h.requests);
      yield* Deferred.fail(first.reply, lostReply());
      yield* Fiber.join(lost);
      // It landed after all, and then someone unarchived it.
      h.registry.set(source, { ...SNAPSHOT, snapshotSequence: 2, threads: [] });
      h.registry.set(source, { ...SNAPSHOT, snapshotSequence: 3 });

      const again = yield* Effect.forkChild(h.commands.archive.run(h.registry, target));
      const second = yield* Queue.take(h.requests);
      expect(second.command.commandId).not.toBe(first.command.commandId);
      yield* Deferred.succeed(second.reply, { sequence: 4 });
      yield* Fiber.join(again);
    }),
  );
});
