import {
  CommandId,
  MessageId,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings as ServerSettingsValue,
} from "@t3tools/contracts";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { selectQuotaTarget, type QuotaObservation } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";
import { linkedEvidence } from "../peer/quotaRouting.ts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { AccountFallback } from "./CommandPolicy.ts";
import { DelegateLaunches } from "./DelegateLaunches.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { routineSpan } from "@t3tools/shared/observability";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";

// Only limits hit this recently move accounts, so turning the setting on never wakes old threads.
const ACCOUNT_SWITCH_WINDOW_MS = 10 * 60 * 1000;

/** A recent failure proves the thread's account ran out, whatever model it picks now. */
function justRanOut(thread: ProjectionStore.LimitRecoveryRow, nowMs: number) {
  return (
    thread.status === "failed" &&
    thread.lastErrorClass === "usage_limit" &&
    thread.archivedAt === null &&
    thread.settledOverride !== "settled" &&
    thread.pendingRuntimeRequest === null &&
    nowMs - DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt) <
      ACCOUNT_SWITCH_WINDOW_MS &&
    (thread.usageLimitResetAt == null || Date.parse(thread.usageLimitResetAt) > nowMs)
  );
}

function canSwitchAccount(thread: ProjectionStore.LimitRecoveryRow, nowMs: number) {
  // A model picked since the failure is no longer the run being continued.
  return (
    thread.latestRunModel === thread.modelSelection.model &&
    (thread.snoozedUntil == null || DateTime.toEpochMillis(thread.snoozedUntil) <= nowMs) &&
    justRanOut(thread, nowMs)
  );
}

/** Continues a thread that just hit a usage limit on another account with usage left. */
export function limitSwitchCommand(
  thread: ProjectionStore.LimitRecoveryRow,
  input: {
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly settings: ServerSettingsValue;
    readonly nowMs: number;
    readonly observed?: QuotaObservation | undefined;
    readonly excludedInstances: ReadonlySet<ProviderInstanceId>;
  },
) {
  if (!thread.latestRunId || !canSwitchAccount(thread, input.nowMs)) return null;
  const origin = thread.delegatedFrom;
  if (origin && !origin.quotaPolicy?.equivalent) return null;
  const choice = selectQuotaTarget({
    selection: thread.modelSelection,
    providers: input.providers,
    excludedInstances: input.excludedInstances,
    observed: origin?.quotaPolicy
      ? linkedEvidence(origin.quotaPolicy.exclusions, origin.threadId, input.observed)
      : input.observed,
    now: input.nowMs,
    settings: input.settings,
    projectId: thread.projectId,
    failure: {},
  });
  if (choice.kind !== "replace") return null;
  const next = choice.selection;
  const identity = `${thread.id}:${thread.latestRunId}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`limit-switch:${identity}`),
    messageId: MessageId.make(`limit-switch:${identity}`),
    threadId: thread.id,
    manualContinuationOfRunId: thread.latestRunId,
    modelSelection: next,
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  } satisfies OrchestrationV2Command;
}

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

function transientDispatch(error: unknown): boolean {
  if (Predicate.isTagged(error, "OrchestratorDispatchError") && "cause" in error)
    return transientDispatch(error.cause);
  return (
    Predicate.isTagged(error, "OrchestratorProjectionError") ||
    Predicate.isTagged(error, "ProjectionStoreReadError") ||
    Predicate.isTagged(error, "CommandReceiptStoreReadError") ||
    Predicate.isTagged(error, "CommandReceiptStoreWriteError") ||
    Predicate.isTagged(error, "EventStoreAppendEventsError") ||
    Predicate.isTagged(error, "SqlError") ||
    Predicate.isTagged(error, "TimeoutError")
  );
}

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const registry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const launches = Option.getOrUndefined(yield* Effect.serviceOption(DelegateLaunches));
  const due = DueHint.make();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const switchAccounts = preferences.fallbackToAvailableAccounts && Option.isSome(registry);
    // Read claims first: a failure committed during this sweep belongs to the next one.
    const claims = yield* projections.getPendingQuotaRecoveries();
    const pending = new Set(claims.map((claim) => claim.runId));
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
      ...(switchAccounts && claims.length > 0
        ? { switchAccountsSince: DateTime.makeUnsafe(nowMs - ACCOUNT_SWITCH_WINDOW_MS) }
        : {}),
    });
    const providers =
      switchAccounts && claims.length && candidates.length
        ? yield* registry.value.getProviders
        : [];
    const observed =
      launches && providers.length ? yield* launches.observations(providers) : undefined;
    // A sweep shares one usage snapshot. Give each login at most one continuation
    // before reading usage again, even if several instances share that login.
    const excludedInstances = new Set<ProviderInstanceId>();
    // Another candidate's account just ran out too, even if the snapshot has not caught up.
    for (const thread of switchAccounts ? candidates : []) {
      if (justRanOut(thread, nowMs)) excludedInstances.add(thread.modelSelection.instanceId);
    }
    let acted = false;
    for (const thread of candidates) {
      const switchCommand =
        switchAccounts && thread.latestRunId && pending.has(thread.latestRunId)
          ? limitSwitchCommand(thread, {
              providers,
              observed,
              settings: preferences,
              nowMs,
              excludedInstances,
            })
          : null;
      if (
        switchCommand !== null &&
        canSwitchAccount(thread, DateTime.toEpochMillis(yield* DateTime.now))
      ) {
        const dispatch = Effect.suspend(() => threads.dispatch(switchCommand)).pipe(
          Effect.provideService(AccountFallback, {
            commandId: switchCommand.commandId,
            threadSelection: thread.modelSelection,
            requestedSelection: undefined,
          }),
          Effect.as(true),
        );
        // Retry once within this claim. Admission still checks stops and edits atomically.
        const switched = yield* dispatch.pipe(
          Effect.catchIf(transientDispatch, () =>
            Effect.gen(function* () {
              if (Option.isNone(registry) || (yield* threads.hasReceipt(switchCommand.commandId)))
                return false;
              const current = yield* settings.getSettings;
              if (!current.fallbackToAvailableAccounts) return false;
              const claims = yield* projections.getPendingQuotaRecoveries();
              if (
                !claims.some(
                  (claim) => claim.threadId === thread.id && claim.runId === thread.latestRunId,
                )
              )
                return false;
              const now = yield* DateTime.now;
              const nowMs = DateTime.toEpochMillis(now);
              const candidates = yield* projections.getLimitRecoveryCandidates({
                now,
                autoResume: current.autoResumeLimitedThreads,
                snooze: current.snoozeLimitedThreads,
                switchAccountsSince: DateTime.makeUnsafe(nowMs - ACCOUNT_SWITCH_WINDOW_MS),
              });
              const fresh = candidates.find((row) => row.id === thread.id);
              if (
                !fresh ||
                fresh.latestRunId !== thread.latestRunId ||
                !modelSelectionsEqual(fresh.modelSelection, thread.modelSelection)
              )
                return false;
              for (const row of candidates)
                if (justRanOut(row, nowMs)) excludedInstances.add(row.modelSelection.instanceId);
              const providers = yield* registry.value.getProviders;
              const retry = limitSwitchCommand(fresh, {
                providers,
                settings: current,
                nowMs,
                excludedInstances,
                observed: launches && (yield* launches.observations(providers)),
              });
              if (
                !retry ||
                !modelSelectionsEqual(retry.modelSelection, switchCommand.modelSelection)
              )
                return false;
              return yield* dispatch;
            }),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.limit-recovery.account-switch-failed", {
              threadId: thread.id,
              cause,
            }).pipe(Effect.as(false)),
          ),
        );
        excludedInstances.add(switchCommand.modelSelection.instanceId);
        if (switched) continue;
      }
      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
      );
      if (command === null) continue;
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          yield* threads.dispatch(command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    for (const claim of claims)
      yield* orchestrator.releaseQuotaRecovery(claim.threadId, claim.runId);
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, wakeAt ?? Infinity, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
