import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2DomainEvent,
  type ServerProvider,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapter.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import {
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    yield* TestClock.setTime(startMs);
    const startAt = DateTime.makeUnsafe(startMs);
    const queries = yield* Queue.unbounded<number>();
    const settings = {
      autoResumeLimitedThreads: true,
      snoozeLimitedThreads: false,
    };

    const databaseLayer = SqlitePersistence.layerMemory;
    const baseRuntime = ProviderReplayHarness.layerWithRegistry(
      { name: "usage-limit-recovery-worker" },
      ProviderAdapterRegistry.layerFromAdapters([]),
      { databaseLayer, runEffectWorker: false, settings },
    );
    const observedProjectionStore = Layer.effect(
      ProjectionStore.ProjectionStoreV2,
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        return ProjectionStore.ProjectionStoreV2.of({
          ...store,
          getLimitRecoveryCandidates: (now) =>
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
              Effect.andThen(store.getLimitRecoveryCandidates(now)),
            ),
        });
      }),
    ).pipe(Layer.provide(baseRuntime));

    const workerDeps = Layer.mergeAll(
      baseRuntime,
      observedProjectionStore,
      Scheduler.layer,
      ServerSettings.layerTest(settings),
    );

    const threadId = ThreadId.make("thread:limit-recovery-idle-sweep");
    const armedRunId = RunId.make("run:limit-recovery-armed");
    const failedRunId = RunId.make("run:limit-recovery-failed");

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      // Seed one armed thread whose resetAt is 60s ahead so SQLite reports a 60s wake time.
      const thread = makeThread(threadId, startAt, {
        limitRecovery: {
          runId: armedRunId,
          resetAt: DateTime.formatIso(DateTime.makeUnsafe(startMs + 60_000)),
          autoResume: true,
        },
      });
      yield* sink.write({
        events: [
          threadCreatedEvent("event:limit-sweep:thread", thread, startAt),
          runEvent(
            "event:limit-sweep:armed-run",
            "run.created",
            makeRun(threadId, armedRunId, startAt, {
              status: "completed",
              completedAt: startAt,
            }),
            startAt,
          ),
        ],
      });

      yield* Layer.build(UsageLimitRecoveryWorker.layer);

      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);

      const streamingEvent: OrchestrationV2DomainEvent = turnItemUpdatedEvent(
        "event:limit-sweep:assistant-delta",
        {
          id: TurnItemId.make("item:limit-sweep:assistant"),
          threadId,
          runId: armedRunId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "running",
          title: null,
          startedAt: DateTime.makeUnsafe(startMs + 60_000),
          completedAt: null,
          updatedAt: DateTime.makeUnsafe(startMs + 60_000),
          type: "assistant_message",
          messageId: MessageId.make("message:limit-sweep:assistant"),
          text: "working",
          streaming: true,
        },
        DateTime.makeUnsafe(startMs + 60_000),
      );
      yield* sink.write({ events: [streamingEvent] });
      yield* TestClock.adjust("30 seconds");

      const failedAt = DateTime.makeUnsafe(startMs + 90_000);
      yield* sink.write({
        events: [
          runEvent(
            "event:limit-sweep:failed-run",
            "run.updated",
            makeRun(threadId, failedRunId, failedAt, {
              ordinal: 2,
              status: "failed",
              completedAt: failedAt,
            }),
            failedAt,
          ),
        ],
      });
      yield* TestClock.adjust("5 seconds");
      // A streaming item does not wake the worker; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(workerDeps));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    providerInstanceId: ProviderInstanceId.make("claude_work"),
    projectId: ProjectId.make("project:limited"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("claude_work"),
      model: "claude-opus-5-5",
    },
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
  };
  return { ...candidate, latestRunModel: candidate.modelSelection.model };
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it.effect.each([
    { cancel: "after its limit", reset: "1 minute", cancelStatus: "failed", resumed: false },
    {
      cancel: "as its limit lands",
      reset: "1 minute",
      cancelStatus: "cancel_requested",
      resumed: false,
    },
    { cancel: "never", reset: "1 minute", cancelStatus: null, resumed: true },
    { cancel: "refused", reset: "3 days", cancelStatus: null, resumed: false },
    { cancel: "unavailable", reset: "3 days", cancelStatus: null, resumed: false },
    { cancel: "switch", reset: "3 days", cancelStatus: null, resumed: true },
    { cancel: "never", reset: "3 days", cancelStatus: null, resumed: true },
  ] as const)(
    "a delegated child limited for $reset whose task is cancelled $cancel resumes at the reset: $resumed",
    ({ cancel, reset, cancelStatus, resumed }) =>
      Effect.gen(function* () {
        const driver = ProviderDriverKind.make("claudeAgent");
        const instanceId = ProviderInstanceId.make("claudeAgent");
        const modelSelection = { instanceId, model: "claude-test" };
        const cwd = yield* checkpointWorkspace("task-cancel-usage-limit");
        let limitInFlight: Effect.Effect<void> = Effect.void;
        const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
        const adapter = McpToolkitSupport.makeScriptedProviderAdapter({
          instanceId,
          driver,
          model: modelSelection.model,
          cwd,
          capabilities: ClaudeProviderCapabilities,
          turns,
          onInterrupt: () => Effect.suspend(() => limitInFlight),
        });
        const provider: ServerProvider = {
          instanceId,
          driver,
          enabled: true,
          installed: true,
          version: "test",
          status: "ready",
          auth: { status: "authenticated", email: "work@example.com" },
          checkedAt: "2026-09-13T00:00:00.000Z",
          models: [
            {
              slug: modelSelection.model,
              name: "Claude Test",
              isCustom: false,
              capabilities: null,
            },
          ],
          slashCommands: [],
          skills: [],
        };
        const instance = {
          instanceId,
          driverKind: driver,
          snapshot: { getSnapshot: Effect.succeed(provider) },
        } as unknown as ProviderInstance;
        const switching = cancel === "switch" || cancel === "refused" || cancel === "unavailable";
        const attempts: CommandId[] = [];
        const spare = ProviderInstanceId.make("claude_spare");
        const other: ServerProvider = {
          ...provider,
          instanceId: spare,
          auth: { status: "authenticated", email: "personal@example.com" },
          usageLimits: {
            checkedAt: provider.checkedAt!,
            windows: [{ id: "session", kind: "session", label: "Session", usedPercent: 20 }],
          },
        };
        const second = {
          ...instance,
          instanceId: spare,
          snapshot: { getSnapshot: Effect.succeed(other) },
        } as unknown as ProviderInstance;
        const sweeps = new Map<string, Effect.Effect<void>>();
        const base = McpToolkitSupport.makeMcpTestBaseLayer({
          prefix: "t3-task-cancel-usage-limit-",
          name: "task-cancel-usage-limit",
          adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([
            adapter,
            McpToolkitSupport.makeScriptedProviderAdapter({
              instanceId: spare,
              driver,
              model: modelSelection.model,
              cwd,
              capabilities: ClaudeProviderCapabilities,
              turns,
            }),
          ]),
          providerRegistry: ProviderRegistryMock.layer(switching ? [provider, other] : [provider]),
          providerInstances: {
            listInstances: Effect.succeed(switching ? [instance, second] : [instance]),
            getInstance: (id) => Effect.succeed(id === spare ? second : instance),
          },
          settings: {
            autoResumeLimitedThreads: true,
            fallbackToAvailableAccounts: switching,
            providerInstances: { [spare]: { enabled: true, driver } },
          },
          environmentDescriptor: descriptorOf(
            EnvironmentId.make("environment:task-cancel-limit"),
            "Task Cancel Limit",
          ),
        });
        const layerTest = Layer.merge(
          OrchestratorMcpService.layer,
          UsageLimitRecoveryWorker.layer.pipe(
            Layer.updateService(ThreadManagement.ThreadManagementService, (threads) => ({
              ...threads,
              dispatch: (command) => {
                if (command.type === "message.dispatch" && command.manualContinuationOfRunId) {
                  attempts.push(command.commandId);
                  if (cancel === "refused")
                    return Effect.fail(
                      new Orchestrator.OrchestratorCommandRejectedError({
                        commandId: command.commandId,
                        commandType: command.type,
                      }),
                    );
                  if (attempts.length === 1 || cancel === "unavailable")
                    return Effect.fail(
                      new Orchestrator.OrchestratorProjectionError({
                        threadId: command.threadId,
                        cause: new Error("temporarily unavailable"),
                      }),
                    );
                }
                return threads.dispatch(command);
              },
            })),
            Layer.provide(
              Layer.succeed(Scheduler.Scheduler, {
                register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
                  Effect.gen(function* () {
                    const context = yield* Effect.context<R>();
                    sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
                  }),
              }),
            ),
          ),
        ).pipe(Layer.provideMerge(base));

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const parentThreadId = ThreadId.make("thread:task-cancel-limit-parent");
          // Read the cursor before forking: `streamDomainEvents` reads it only once the fiber
          // runs, so an event committed in between would be missed and the join would hang.
          const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
            eventSink
              .latestSequence()
              .pipe(
                Effect.flatMap((afterSequence) =>
                  orchestrator
                    .streamDomainEventsFrom(afterSequence)
                    .pipe(
                      Stream.filter(predicate),
                      Stream.take(1),
                      Stream.runDrain,
                      Effect.forkScoped,
                    ),
                ),
              );
          const turnRunning = () =>
            watch(
              (event) =>
                event.type === "provider-turn.updated" && event.payload.status === "running",
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create-parent"),
            threadId: parentThreadId,
            projectId: ProjectId.make("project:task-cancel-limit"),
            title: "Parent",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          const parentRunning = yield* turnRunning();
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("start-parent"),
            threadId: parentThreadId,
            messageId: MessageId.make("message:start-parent"),
            text: "Delegate a review",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          yield* Fiber.join(parentRunning);
          const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
          const childRunning = yield* turnRunning();
          const delegation = {
            type: "delegated_task.request",
            commandId: CommandId.make("delegate"),
            parentThreadId,
            parentRunId: parentRun.id,
            parentNodeId: parentRun.rootNodeId!,
            task: "Review the change",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            completionWake: "always",
            createdBy: "agent",
            creationSource: "mcp",
          } as const;
          const scope: McpInvocationScope = {
            environmentId: EnvironmentId.make("environment:task-cancel-limit"),
            requestNamespace: "provider-session:task-cancel-limit",
            thread: {
              threadId: parentThreadId,
              providerSessionId: "provider-session:task-cancel-limit",
              providerInstanceId: instanceId,
            },
            client: undefined,
            capabilities: new Set(["orchestration"]),
            issuedAt: 1,
          };
          const viaTool = {
            task: delegation.task,
            mode: "async",
            clientRequestId: "accepted",
          } as const;
          if (reset === "3 days") yield* service.delegateTask(scope, viaTool);
          else yield* orchestrator.dispatch(delegation);
          yield* worker.drain();
          yield* Fiber.join(childRunning);
          const task = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
          const childThreadId = task.childThreadId!;
          const child = turns.find((entry) => entry.turn.threadId === childThreadId)!;
          const childTurn = (yield* orchestrator.getThreadProjection(childThreadId))
            .providerTurns[0]!;
          const sweep = Effect.andThen(
            Effect.suspend(() => sweeps.get("usage-limit-recovery")!),
            worker.drain(),
          );
          const cancelTask = Effect.gen(function* () {
            const result = yield* service.cancelTask(scope, {
              taskId: task.id,
              clientRequestId: "cancel-task",
            });
            yield* worker.drain();
            return result.status;
          });
          const now = yield* DateTime.now;
          const resetAt = DateTime.formatIso(
            DateTime.addDuration(now, Duration.fromInputUnsafe(reset)),
          );
          const childFailed = yield* watch(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === child.turn.runId &&
              event.payload.status === "failed",
          );
          const hitLimit = Effect.forEach(
            [
              {
                type: "provider_turn.updated",
                driver,
                providerTurn: { ...childTurn, status: "failed", completedAt: now },
              },
              {
                type: "turn.terminal",
                driver,
                providerThreadId: childTurn.providerThreadId,
                providerTurnId: childTurn.id,
                runOrdinal: child.turn.runOrdinal,
                failureItemOrdinal: 1,
                status: "failed",
                failure: {
                  class: "usage_limit",
                  message: "Claude usage limit reached.",
                  code: null,
                  retryable: null,
                  resetAt,
                },
                threadDisposition: "reusable",
              },
            ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>,
            (event) => Queue.offer(child.events, event),
            { discard: true },
          );
          let cancelled: string | null = null;
          if (cancel === "as its limit lands") {
            limitInFlight = hitLimit;
            cancelled = yield* cancelTask;
          } else {
            yield* hitLimit;
          }
          yield* Fiber.join(childFailed);
          yield* worker.drain();
          if (switching) {
            const original = (yield* orchestrator.getThreadProjection(childThreadId)).runs[0]!;
            assert.isTrue(original.quotaRecoveryPending);
            yield* orchestrator.recoverDelegatedTask(childThreadId);
            assert.isNull(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!.result,
            );
            const threads = yield* ThreadManagement.ThreadManagementService;
            const wait = threads.waitForThread({
              projectId: ProjectId.make("project:task-cancel-limit"),
              threadId: childThreadId,
              runId: original.id,
              timeoutMs: 100,
              untilDelegatedWorkSettled: true,
            });
            const waiting = yield* wait.pipe(Effect.forkScoped);
            yield* TestClock.adjust("100 millis");
            assert.isTrue((yield* Fiber.join(waiting)).timedOut);
            const replacementRunning = yield* turnRunning();
            yield* sweep;
            const key = CommandId.make(`limit-switch:${childThreadId}:${original.id}`);
            assert.deepEqual(attempts, cancel === "refused" ? [key] : [key, key]);
            if (cancel !== "switch") {
              yield* worker.drain();
              yield* sweep;
              yield* orchestrator.recoverDelegatedTask(childThreadId);
              yield* orchestrator.recoverDelegatedTask(childThreadId);
              const failed = yield* orchestrator.getThreadProjection(childThreadId);
              assert.isFalse(failed.runs[0]?.quotaRecoveryPending);
              assert.lengthOf(failed.runs, 1);
              const parent = yield* orchestrator.getThreadProjection(parentThreadId);
              assert.deepEqual(
                parent.subagents.map((task) => task.status),
                ["failed"],
              );
              assert.lengthOf(attempts, cancel === "refused" ? 1 : 2);
              return;
            }
            yield* Fiber.join(replacementRunning);
            yield* sweep;
            const switched = yield* orchestrator.getThreadProjection(childThreadId);
            assert.deepEqual(
              switched.runs.map((r) => r.providerInstanceId),
              [instanceId, spare],
            );
            assert.equal(switched.runs[1]?.quotaContinuationOfRunId, original.id);
            assert.isFalse(switched.runs[0]?.quotaRecoveryPending);
            assert.lengthOf(turns, 3);
            const replacement = turns[2]!;
            const turn = switched.providerTurns.find(
              (t) => t.runAttemptId === replacement.turn.attemptId,
            )!;
            const completed = yield* watch(
              (e) =>
                e.type === "run.updated" &&
                e.threadId === childThreadId &&
                e.payload.status === "completed",
            );
            yield* Queue.offer(replacement.events, {
              type: "provider_turn.updated",
              driver,
              providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
            });
            yield* Queue.offer(replacement.events, {
              type: "turn.terminal",
              driver,
              providerThreadId: turn.providerThreadId,
              providerTurnId: turn.id,
              runOrdinal: replacement.turn.runOrdinal,
              status: "completed",
              failure: null,
              threadDisposition: "reusable",
            });
            yield* Fiber.join(completed);
            yield* worker.drain();
            const result = yield* wait;
            assert.isFalse(result.timedOut);
            assert.equal(result.resultRun?.id, switched.runs[1]!.id);
            yield* orchestrator.recoverDelegatedTask(childThreadId);
            yield* orchestrator.recoverDelegatedTask(childThreadId);
            const finished = yield* orchestrator.getThreadProjection(parentThreadId);
            assert.deepEqual(
              finished.subagents.map((t) => t.status),
              ["completed"],
            );
            return;
          }
          yield* sweep;
          if (cancel === "after its limit") cancelled = yield* cancelTask;
          if (cancel === "never") {
            const sibling = { ...delegation, commandId: CommandId.make("waiting-sibling") };
            yield* orchestrator.dispatch(sibling);
            const siblings = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents;
            const waiting = siblings.find((item) => item.id !== task.id)!;
            const parked = yield* Deferred.make<void>();
            const start = yield* worker
              .runOnce({
                launchSlot: { capacity: 1, release: Deferred.succeed(parked, undefined) },
              })
              .pipe(Effect.forkScoped);
            yield* Deferred.await(parked);
            if (reset === "3 days") {
              // A reset this far out fails the start instead of holding it for days.
              yield* Fiber.join(start);
              const refused = yield* orchestrator.getThreadProjection(waiting.childThreadId!);
              assert.deepEqual(
                refused.runs.map((run) => [run.status, run.startedAt]),
                [["failed", null]],
              );
              assert.deepEqual(
                refused.turnItems.flatMap((item) =>
                  item.type === "error" ? [[item.failure.class, item.failure.resetAt]] : [],
                ),
                [["usage_limit", resetAt]],
              );
              assert.lengthOf(turns, 2);
              const delivery = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!
                .delegatedCompletion!.delivery!;
              // The wake ProviderContinuationService dispatches; this layer stubs its queue.
              yield* orchestrator.dispatch({
                type: "message.dispatch",
                commandId: CommandId.make("wake-parent"),
                threadId: parentThreadId,
                messageId: delivery.messageId,
                text: "",
                attachments: [],
                dispatchMode: { type: "queue_after_active" },
                createdBy: "agent",
                creationSource: "server",
                delegatedCompletion: {
                  parentRunId: parentRun.id,
                  generation: delivery.generation,
                  taskIds: delivery.taskIds,
                },
              });
              const wake = (yield* orchestrator.getThreadProjection(parentThreadId)).messages.find(
                (message) => message.id === delivery.messageId,
              )!;
              assert.include(
                wake.text,
                `${waiting.id} in child thread ${waiting.childThreadId} [failed]:\nclaudeAgent has reached its usage limit for claude-test, so this task did not start. The limit resets at ${resetAt}.`,
              );
              const refusal = yield* service
                .delegateTask(scope, { task: "Review again", mode: "async" })
                .pipe(Effect.flip);
              assert.equal(refusal.code, "usage_limit");
              assert.include(refusal.message, `resets at ${resetAt}`);
              assert.lengthOf(
                (yield* orchestrator.getThreadProjection(parentThreadId)).subagents,
                2,
              );
              assert.equal((yield* service.delegateTask(scope, viaTool)).taskId, task.id);
              assert.equal(
                (yield* service.capabilities(scope)).providers[0]!.usageLimitResetAt,
                resetAt,
              );
              yield* sweep;
              yield* TestClock.adjust(reset);
              yield* sweep;
              assert.deepEqual(
                (yield* orchestrator.getThreadProjection(waiting.childThreadId!)).messages.map(
                  (message) => message.text,
                ),
                ["Review the change"],
              );
            } else {
              assert.deepEqual((yield* service.taskStatus(scope, waiting.id)).startHeld, {
                until: resetAt,
                reason: "usage_limit",
              });
              yield* TestClock.adjust("59 seconds");
              yield* orchestrator.dispatch(sibling);
              assert.deepEqual(
                (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.map(
                  (item) => item.id,
                ),
                siblings.map((item) => item.id),
              );
              assert.lengthOf(turns, 2);
              yield* service.cancelTask(scope, {
                taskId: waiting.id,
                clientRequestId: "cancel-waiting",
              });
              yield* Fiber.join(start);
              yield* TestClock.adjust("1 second");
              assert.lengthOf(turns, 2);
            }
          }
          assert.equal(cancelled, cancelStatus);
          if (cancel !== "never") yield* TestClock.adjust("1 minute");
          yield* sweep;
          const childAfter = yield* orchestrator.getThreadProjection(childThreadId);
          assert.deepEqual(
            childAfter.messages.flatMap((message) =>
              message.role === "user" ? [message.text] : [],
            ),
            resumed ? ["Review the change", "Continue where you left off."] : ["Review the change"],
          );
        }).pipe(Effect.provide(layerTest));
      }),
  );
});

describe("limitSwitchCommand", () => {
  const claude = (id: string, usedPercent: number): ServerProvider => ({
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", email: id + "@example.com" },
    checkedAt: "2026-10-19T11:00:00.000Z",
    models: [{ slug: "claude-opus-5-5", name: "Opus 5.5", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: "2026-10-19T11:00:00.000Z",
      windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent }],
    },
  });
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    fallbackToAvailableAccounts: true,
    providerInstances: Object.fromEntries(
      ["claude_work", "claude_personal"].map((id) => [
        ProviderInstanceId.make(id),
        { driver: ProviderDriverKind.make("claudeAgent"), enabled: true },
      ]),
    ),
  };
  // The work account's bars are stale: the turn that just failed is the proof it is spent.
  const providers = [claude("claude_work", 40), claude("claude_personal", 20)];
  const input = { providers, settings, nowMs, excludedInstances: new Set<ProviderInstanceId>() };
  const justLimited = failedThread(60_000, -HOUR_MS);

  it("respects the source host's opt-in and subscription exclusions during recovery", () => {
    const origin = {
      environmentId: EnvironmentId.make("source"),
      threadId: ThreadId.make("source-thread"),
      title: "Parent",
    };
    for (const delegatedFrom of [
      origin,
      { ...origin, quotaPolicy: { equivalent: false, exclusions: [] } },
      {
        ...origin,
        quotaPolicy: {
          equivalent: true,
          exclusions: [{ driver: providers[1]!.driver, resetAt: nowMs + 60000 }],
        },
      },
    ])
      assert.isNull(
        UsageLimitRecoveryWorker.limitSwitchCommand({ ...justLimited, delegatedFrom }, input),
      );
    assert.isNotNull(
      UsageLimitRecoveryWorker.limitSwitchCommand(
        {
          ...justLimited,
          delegatedFrom: { ...origin, quotaPolicy: { equivalent: true, exclusions: [] } },
        },
        input,
      ),
    );
  });

  it("continues the same model on another account, never a different model", () => {
    assert.deepInclude(UsageLimitRecoveryWorker.limitSwitchCommand(justLimited, input), {
      type: "message.dispatch",
      createdBy: "agent",
      manualContinuationOfRunId: RunId.make("run:limited"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("claude_personal"),
        model: "claude-opus-5-5",
      },
    });
    assert.isNull(UsageLimitRecoveryWorker.limitSwitchCommand(failedThread(60_000, 0), input));
    assert.isNull(
      UsageLimitRecoveryWorker.limitSwitchCommand(
        { ...justLimited, latestRunModel: "sonnet" },
        input,
      ),
    );

    const model = providers[0]!.models[0]!;
    const opus = { ...model, aliases: ["default"] };
    const sonnet = { ...opus, slug: "sonnet" };
    const viaDefault = {
      ...justLimited,
      modelSelection: { ...justLimited.modelSelection, model: "default" },
      latestRunModel: "default",
    };
    const work = { ...providers[0]!, models: [opus] };
    // Each login resolves "default" independently. Keep the model that ran.
    const cases: ReadonlyArray<
      readonly [typeof justLimited, ServerProvider, ServerProvider["models"], string | null]
    > = [
      [justLimited, providers[0]!, [{ ...model, slug: "sonnet" }], null],
      [justLimited, providers[0]!, [{ ...model, slug: "opus", aliases: [model.slug] }], model.slug],
      [viaDefault, work, [sonnet, model], model.slug],
      [viaDefault, work, [sonnet], null],
      [viaDefault, work, [opus], "default"],
    ];
    for (const [thread, source, models, expected] of cases) {
      const result = UsageLimitRecoveryWorker.limitSwitchCommand(thread, {
        ...input,
        providers: [source, { ...providers[1]!, models }],
      });
      if (expected === null) assert.isNull(result);
      else
        assert.deepInclude(result?.modelSelection, {
          instanceId: providers[1]!.instanceId,
          model: expected,
        });
    }
  });

  it.effect("arms ordinary recovery immediately when the only spare was already assigned", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(nowMs);
      const dispatched = yield* Queue.unbounded<readonly [string, string]>();
      const armed = yield* Queue.unbounded<string>();
      const first = failedThread(60_000, -30_000);
      const second = {
        ...first,
        id: ThreadId.make("thread:second"),
        latestRunId: RunId.make("run:second"),
      };
      // A model picked since the failure skips the switch, not the usual recovery,
      // and its account still counts as spent, also once recovery snoozes it.
      const personal = ProviderInstanceId.make("claude_personal");
      const changed = {
        ...first,
        id: ThreadId.make("thread:changed"),
        latestRunId: RunId.make("run:changed"),
        providerInstanceId: personal,
        modelSelection: { instanceId: personal, model: "sonnet" },
      };
      const snoozed = {
        ...changed,
        snoozedUntil: DateTime.makeUnsafe(nowMs + HOUR_MS),
        limitRecovery: {
          runId: changed.latestRunId!,
          resetAt: changed.usageLimitResetAt!,
          autoResume: true,
        },
      };
      const spare = ProviderInstanceId.make("claude_spare");
      const runtime = ProviderReplayHarness.layerWithRegistry(
        { name: "account-recovery" },
        ProviderAdapterRegistry.layerFromAdapters([]),
        { databaseLayer: SqlitePersistence.layerMemory, runEffectWorker: false },
      );
      const layer = UsageLimitRecoveryWorker.layer.pipe(
        Layer.updateService(ProjectionStore.ProjectionStoreV2, (store) => ({
          ...store,
          getPendingQuotaRecoveries: () =>
            Clock.currentTimeMillis.pipe(
              Effect.map((now) =>
                now === nowMs
                  ? [first, second, changed].map((t) => ({ threadId: t.id, runId: t.latestRunId! }))
                  : [],
              ),
            ),
          getLimitRecoveryCandidates: () =>
            Clock.currentTimeMillis.pipe(
              Effect.map((now) => (now === nowMs ? [first, second, changed] : [snoozed])),
            ),
          getLimitRecoveryWakeAt: () => Effect.succeed(null),
        })),
        Layer.updateService(Orchestrator.OrchestratorV2, (orchestrator) => ({
          ...orchestrator,
          releaseQuotaRecovery: () => Effect.void,
          autoArmLimitRecovery: (command) =>
            Queue.offer(armed, command.threadId).pipe(Effect.asVoid),
        })),
        Layer.updateService(ThreadManagement.ThreadManagementService, (threads) => ({
          ...threads,
          dispatch: (command) =>
            command.type === "message.dispatch"
              ? Queue.offer(dispatched, [
                  command.threadId,
                  command.modelSelection!.instanceId,
                ] as const).pipe(Effect.as({} as never))
              : Effect.die("Expected an account-switch message dispatch"),
        })),
        Layer.updateService(ProviderRegistry.ProviderRegistry, (registry) => ({
          ...registry,
          getProviders: Effect.succeed([...providers, claude(spare, 30)]),
        })),
        Layer.provideMerge(
          Layer.mergeAll(
            runtime,
            Scheduler.layer,
            ProviderRegistry.layerEmpty,
            ServerSettings.layerTest({
              ...settings,
              providerInstances: {
                ...settings.providerInstances,
                [spare]: { driver: ProviderDriverKind.make("claudeAgent"), enabled: true },
              },
              snoozeLimitedThreads: true,
              autoResumeLimitedThreads: true,
            }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        assert.deepEqual(yield* Queue.take(dispatched), [first.id, spare]);
        yield* TestClock.adjust("5 seconds");
        assert.deepEqual(yield* Queue.takeAll(armed), [second.id, changed.id]);
        assert.equal(yield* Queue.size(dispatched), 0);
      }).pipe(Effect.provide(layer));
    }),
  );
});
