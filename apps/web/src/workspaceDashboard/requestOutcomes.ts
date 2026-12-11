/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  CommandId,
  MessageId,
  OrchestrationV2DispatchCommandError,
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
  ScopedProjectRef,
  ScopedThreadRef,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { toastManager } from "../components/ui/toast";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";
import { useNowMinute } from "../hooks/useNowMinute";
import { randomUUID } from "../lib/utils";
import { receiptDurationMs } from "./decisionQueue";
import { requestKey, type Space } from "./model";

const payload = Schema.Union([
  Schema.Struct({ type: Schema.Literal("approval"), decision: ProviderApprovalDecision }),
  Schema.Struct({ type: Schema.Literal("question"), answers: ProviderUserInputAnswers }),
  Schema.Struct({ type: Schema.Literal("reply"), text: Schema.String }),
]);
export type RequestPayload = typeof payload.Type;

/** What the user did with a request, or with a suggestion from the decision feed. */
const outcome = Schema.Struct({
  ref: ScopedThreadRef,
  project: ScopedProjectRef,
  title: Schema.String,
  kind: Schema.Literals(["approval", "question", "reply", "suggestion"]),
  since: Schema.String,
  status: Schema.Literals(["sending", "unconfirmed", "failed", "sent", "dismissed", "handled"]),
  at: Schema.Number,
  label: Schema.optionalKey(Schema.String),
  commandId: Schema.optionalKey(CommandId),
  messageId: Schema.optionalKey(MessageId),
  payload: Schema.optionalKey(payload),
  error: Schema.optionalKey(Schema.String),
  /** The host answered no, and answers no again to the same command ID. */
  rejected: Schema.optionalKey(Schema.Boolean),
});
export type RequestOutcome = typeof outcome.Type;

/** A request or suggestion that no longer needs the user. */
export type HandledRequest = RequestOutcome & {
  readonly key: string;
  readonly status: "sent" | "dismissed" | "handled";
};

export const outcomesStorageKey = "t3code:workspace-request-outcomes:v1";
const outcomes = Schema.Record(Schema.String, outcome);
const none: typeof outcomes.Type = {};
const RESPONSE_TIMEOUT_MS = 15_000;
const UNSENT_MS = 86_400_000;

const isDispatchError = Schema.is(OrchestrationV2DispatchCommandError);

function isCurrent({ kind, status, at }: RequestOutcome, now: number) {
  const done = status === "sent" || status === "dismissed" || status === "handled";
  return at + (done && kind !== "reply" ? receiptDurationMs : UNSENT_MS) > now;
}

export function readOutcome(key: string): RequestOutcome | undefined {
  return readLocalStorageValue(outcomesStorageKey, none, outcomes)[key];
}

export function writeOutcome(key: string, value: Omit<RequestOutcome, "at"> | null) {
  const now = Date.now();
  writeLocalStorageValue(
    outcomesStorageKey,
    ({ [key]: _, ...others }) =>
      Object.fromEntries(
        Object.entries(value ? { ...others, [key]: { ...value, at: now } } : others).filter(
          ([, entry]) => isCurrent(entry, now),
        ),
      ),
    none,
    outcomes,
  );
}

export function useRequestOutcomes(): typeof outcomes.Type {
  const now = Date.parse(useNowMinute() + ":00.000Z");
  const [stored] = useLocalStorage(outcomesStorageKey, none, outcomes);
  return Object.fromEntries(Object.entries(stored).filter(([, entry]) => isCurrent(entry, now)));
}

/** What is kept to show a request after its thread stops asking. */
export function describeRequest({ ref, project, thread, kind, since }: Space["waiting"][number]) {
  return {
    ref,
    project: { environmentId: project.environmentId, projectId: project.id },
    title: thread.title,
    kind,
    since,
  };
}

/**
 * Splits off what the user has dealt with: answered requests drop out of `waiting`, and `handled`
 * holds them, the dismissed and the handled for 15 minutes. `openDecisions` are the keys of the
 * feed's open cards.
 */
export function useHandledRequests(
  waiting: Space["waiting"],
  openDecisions: readonly string[] = [],
): {
  readonly waiting: Space["waiting"];
  readonly handled: readonly HandledRequest[];
} {
  const entries = useRequestOutcomes();
  const open = new Set([...waiting.map(requestKey), ...openDecisions]);
  return {
    waiting: waiting.filter((request) => entries[requestKey(request)]?.status !== "sent"),
    handled: Object.entries(entries).flatMap(([key, entry]): HandledRequest[] => {
      const { status, kind } = entry;
      if (kind === "reply") return [];
      if (status === "sent") return [{ ...entry, key, status }];
      if (status !== "dismissed" && status !== "handled") return [];
      return open.has(key) ? [] : [{ ...entry, key, status }];
    }),
  };
}

type Ordered = Pick<RequestOutcome, "kind" | "since" | "ref">;

/** The order requests wait in, so an answered one keeps its place. */
export function inRequestOrder<T extends Ordered>(requests: readonly T[]): readonly T[] {
  return requests.toSorted(
    (left, right) =>
      left.kind.localeCompare(right.kind) ||
      left.since.localeCompare(right.since) ||
      threadKey(left.ref).localeCompare(threadKey(right.ref)),
  );
}

const inFlight = new Set<string>();

/** False for a send that a reload cut off. */
export function isSending(key: string) {
  return inFlight.has(key);
}

/**
 * Sends an answer or reply, saving its IDs first. The host ignores a command ID it has seen, so a
 * retry after a reload or a lost answer can't send twice.
 */
export async function sendOnce({
  key,
  request,
  payload,
  label,
  confirm,
  isOpen,
  run,
}: {
  readonly key: string;
  readonly request: Pick<RequestOutcome, "ref" | "project" | "title" | "kind" | "since">;
  readonly payload: RequestPayload;
  readonly label: string;
  readonly confirm?: () => Promise<boolean>;
  readonly isOpen: () => boolean;
  readonly run: (
    ids: { readonly commandId: CommandId; readonly messageId: MessageId },
    signal: AbortSignal,
  ) => Promise<AtomCommandResult<unknown, unknown>>;
}): Promise<void> {
  if (inFlight.has(key)) return;
  inFlight.add(key);
  try {
    if (confirm && !(await confirm())) return;
    const previous = readOutcome(key);
    if (!isOpen() || (previous?.status === "sent" && previous.kind !== "reply")) return;

    const repeat =
      previous?.status !== "sent" && JSON.stringify(previous?.payload) === JSON.stringify(payload)
        ? previous
        : undefined;
    const commandId =
      (repeat?.rejected ? undefined : repeat?.commandId) ?? CommandId.make(randomUUID());
    const messageId = repeat?.messageId ?? MessageId.make(randomUUID());
    const sending = { ...request, label, commandId, messageId, status: "sending" } as const;
    writeOutcome(key, { ...sending, payload });
    if (readOutcome(key)?.commandId !== commandId) {
      toastManager.add({
        type: "error",
        title: `Couldn’t send ${label}`,
        description: "This device has no room to save it first.",
      });
      return;
    }

    const result = await run({ commandId, messageId }, AbortSignal.timeout(RESPONSE_TIMEOUT_MS));
    // Another tab has since answered it.
    if (readOutcome(key)?.commandId !== commandId) return;
    if (result._tag === "Success") {
      writeOutcome(key, { ...sending, status: "sent" });
      return;
    }
    const error = squashAtomCommandFailure(result);
    const rejected = isDispatchError(error);
    const wasUnknown = repeat?.status === "unconfirmed" || repeat?.status === "sending";
    // A failed reconnect can't settle the first attempt, so it stays unknown until the host answers.
    const unknown = !rejected && (wasUnknown || isAtomCommandOutcomeUnknown(result));
    writeOutcome(key, {
      ...sending,
      payload,
      status: unknown ? "unconfirmed" : "failed",
      rejected,
      error: thrownErrorMessage(error) ?? "",
    });
  } finally {
    inFlight.delete(key);
  }
}
