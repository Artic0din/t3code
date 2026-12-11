/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import {
  type ProviderApprovalOption,
  type ProviderUserInputAnswers,
  AuthOrchestrationOperateScope,
} from "@t3tools/contracts";
import type { RequestNominee } from "./RequestQueue";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";
import { RegistryContext, useAtomRefresh, useAtomValue } from "@effect/atom-react";

import { canSnooze } from "@t3tools/client-runtime/state/thread-settled";
import { Link } from "@tanstack/react-router";

import type {
  PendingThreadRequests,
  ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import { AsyncResult, Atom } from "effect/reactivity";

import { CheckIcon, ChevronRightIcon, CircleSlashIcon, ReplyIcon } from "lucide-react";

import { useContext, useState } from "react";

import { CompactTime } from "./CompactTime";
import { ProjectFavicon } from "../components/ProjectFavicon";
import { toastManager } from "../components/ui/toast";
import { requestConfirmDialog } from "../confirmDialog";
import { RequestAction } from "./RequestAction";
import { Textarea } from "../components/ui/textarea";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";

import {
  environmentThreadDetails,
  environmentThreadStateAtom,
  threadEnvironment,
} from "../state/threads";

import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { offerUndo, requestCardId, requestFeedCard } from "./dismissals";
import { useHiddenRequests } from "./hiddenRequests";
import { requestKey } from "./model";
import { dashboardApprovalOptions, ApprovalDetails } from "./RequestApproval";

import { DismissRequest } from "./RequestDismiss";
import {
  describeRequest,
  isSending,
  sendOnce,
  useRequestOutcomes,
  writeOutcome,
  type RequestOutcome,
  type RequestPayload,
} from "./requestOutcomes";
import { QuestionFields } from "./RequestQuestion";
import { ClockTime } from "./RequestReceipt";
import { SnoozeRequest } from "./RequestSnooze";
import { requestActionsClass } from "./requestStyles";
import { useDismissals } from "./WorkspaceDecisions";

const emptyThreadStateAtom = Atom.make(AsyncResult.success(EMPTY_ENVIRONMENT_THREAD_STATE));

const noPendingRequestsAtom = Atom.make<PendingThreadRequests | null>(null);

function sendStatus(key: string, outcome: RequestOutcome | undefined) {
  // A reload cut this one off, so the host may have it.
  return outcome?.status === "sending" && !isSending(key) ? "unconfirmed" : outcome?.status;
}

/** The chosen answers as their buttons read. */
function answersLabel(question: ThreadPendingUserInput, answers: ProviderUserInputAnswers) {
  const chosen = question.questions.flatMap(({ id, options }) =>
    [answers[id] ?? []]
      .flat()
      .map(
        (value) =>
          options.find((option) => (option.value ?? option.label) === value)?.label ?? value,
      ),
  );
  return chosen.length > 0 ? `“${chosen.join(", ")}”` : "";
}

export function RequestCard({
  request,
  anchor,
  focused,
  now,
}: {
  readonly request: RequestNominee;
  readonly anchor: string;
  readonly focused: boolean;
  readonly now: string;
}) {
  const { ref, requestId } = request;
  const { environmentId, threadId } = ref;
  // A card answered in its chat needs none of that chat's content here.
  const detailAtom = request.chatOnly
    ? emptyThreadStateAtom
    : environmentThreadStateAtom(environmentId, threadId);
  const detailState = useAtomValue(detailAtom, (detail) => {
    if (detail._tag === "Failure") return "error";
    if (detail._tag !== "Success") return "loading";
    if (detail.value.error._tag === "Some") return "error";
    return detail.value.status === "live" || detail.value.status === "deleted"
      ? "loaded"
      : "loading";
  });
  const retryDetail = useAtomRefresh(detailAtom);
  const pending = useAtomValue(
    request.chatOnly ? noPendingRequestsAtom : environmentThreadDetails.pendingRequestsAtom(ref),
  );
  const approval =
    request.kind === "approval"
      ? pending?.approvals.find((entry) => entry.requestId === requestId)
      : undefined;
  const question =
    request.kind === "question"
      ? pending?.userInputs.find((entry) => entry.requestId === requestId)
      : undefined;
  const canReply = approval?.responseCapability === "live";
  const canOperate = useEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope);
  const respondToApproval = useAtomCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const respondToUserInput = useAtomCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const registry = useContext(RegistryContext);
  const [reply, setReply] = useState<string | null>(null);
  const [dismissing, setDismissing] = useState(false);
  const { hide } = useHiddenRequests();
  const dismissals = useDismissals();
  const key = requestKey(request);
  const replyKey = key + ":reply";
  const outcomes = useRequestOutcomes();
  const answer = outcomes[key];
  const lastReply = outcomes[replyKey];
  const answerStatus = sendStatus(key, answer);
  const replyStatus = sendStatus(replyKey, lastReply);
  const disabled = !canOperate || answerStatus === "sending" || answerStatus === "unconfirmed";
  const unsentReply = lastReply?.payload?.type === "reply" ? lastReply.payload.text : "";
  const replyDisabled = !canOperate || replyStatus === "sending" || replyStatus === "unconfirmed";

  function setAside(status: "dismissed" | "handled") {
    writeOutcome(key, { ...describeRequest(request), status });
    hide(key);
    offerUndo(status === "dismissed" ? "Dismissed" : "Marked handled", () => {
      hide(key, 0);
      writeOutcome(key, null);
      dismissals?.restore(new Set([requestCardId(request)]));
    });
  }

  function send(payload: RequestPayload, label: string, option?: ProviderApprovalOption) {
    const warning =
      option?.warning ??
      (option?.decision === "acceptAlways" ? "Allow this request permanently?" : undefined);
    void sendOnce({
      key: payload.type === "reply" ? replyKey : key,
      request: {
        ...describeRequest(request),
        ...(payload.type === "reply" ? { kind: "reply" as const } : {}),
      },
      payload,
      label,
      confirm: async () =>
        warning === undefined ||
        (await requestConfirmDialog(warning, { initialFocus: "cancel" })) === true,
      isOpen: () => {
        const live = registry.get(environmentThreadDetails.pendingRequestsAtom(ref));
        return (
          readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) &&
          [...(live?.approvals ?? []), ...(live?.userInputs ?? [])].some(
            (entry) => entry.requestId === requestId,
          )
        );
      },
      run: ({ commandId, messageId }, signal) => {
        const input = { commandId, threadId };
        switch (payload.type) {
          case "approval":
            return respondToApproval(
              { environmentId, input: { ...input, requestId, decision: payload.decision } },
              { signal },
            );
          case "question":
            return respondToUserInput(
              { environmentId, input: { ...input, requestId, answers: payload.answers } },
              { signal },
            );
          case "reply":
            // A message sent now would make T3 decline the approval, so it waits for the turn to end.
            return startTurn(
              {
                environmentId,
                input: {
                  ...input,
                  message: { messageId, role: "user", text: payload.text, attachments: [] },
                  runtimeMode: request.thread.runtimeMode,
                  interactionMode: request.thread.interactionMode,
                  dispatchMode: "queue",
                },
              },
              { signal },
            );
        }
      },
    });
  }

  function retry({ payload, label }: RequestOutcome) {
    if (payload) send(payload, label ?? "");
  }

  const openChat = (
    <RequestAction
      variant="outline"
      render={<Link to="/$environmentId/$threadId" params={buildThreadRouteParams(ref)} />}
    >
      Open chat
    </RequestAction>
  );
  return (
    <article
      id={anchor}
      tabIndex={-1}
      data-workspace-request-card=""
      ref={(node) => {
        if (!focused || !node) return;
        node.focus({ preventScroll: true });
        node.scrollIntoView({ block: "nearest" });
      }}
    >
      <header data-workspace-request-heading="">
        <span data-home-project-mark="">
          <ProjectFavicon project={request.project} className="size-3.5 shrink-0" defer />
        </span>
        <h3>{request.thread.title}</h3>
        <time dateTime={request.since}>
          <CompactTime timestamp={request.since} />
        </time>
        <SnoozeRequest
          request={request}
          disabled={disabled}
          snoozesThread={canOperate && question !== undefined && canSnooze(request.thread, { now })}
        />
        <button
          type="button"
          data-workspace-request-utility=""
          aria-label="Dismiss"
          aria-expanded={dismissing}
          disabled={answerStatus === "sending"}
          onClick={() => setDismissing(!dismissing)}
        >
          <CircleSlashIcon aria-hidden />
        </button>
        <button
          type="button"
          data-workspace-request-utility=""
          aria-label="Mark handled"
          disabled={answerStatus === "sending"}
          onClick={() => setAside("handled")}
        >
          <CheckIcon aria-hidden />
        </button>
      </header>
      <div data-workspace-request-body="">
        {dismissing ? (
          <DismissRequest
            onDismiss={(reason, note) => {
              try {
                dismissals?.dismiss(requestFeedCard(request), reason, note);
              } catch (error) {
                toastManager.add({
                  type: "error",
                  title: "Couldn’t dismiss",
                  description: thrownErrorMessage(error) ?? "",
                });
                return;
              }
              setAside("dismissed");
            }}
          />
        ) : null}
        <p data-workspace-request-meta="">
          <span>{request.project.title}</span>
          <ChevronRightIcon aria-hidden />
          {request.kind === "approval" ? "needs your ok" : "asked a question"}
        </p>
        {request.parentTitle ? (
          <p className="text-xs text-muted-foreground wrap-anywhere">
            {`Parent chat: ${request.parentTitle}`}
          </p>
        ) : null}
        {!approval && !question && !request.chatOnly ? (
          detailState === "loading" ? (
            <p className="text-xs text-muted-foreground" role="status">
              Loading…
            </p>
          ) : (
            <p className="text-xs text-muted-foreground" role="alert">
              {detailState === "error"
                ? "Could not load this thread"
                : "This request is no longer available."}
            </p>
          )
        ) : null}
        {approval ? <ApprovalDetails approval={approval} /> : null}
        {question && question.questions.length > 0 ? (
          <QuestionFields
            request={question}
            disabled={disabled}
            openChat={openChat}
            onSend={(answers) =>
              send({ type: "question", answers }, answersLabel(question, answers))
            }
          />
        ) : (
          <div className={requestActionsClass}>
            {!approval && !question && detailState === "error" ? (
              <RequestAction variant="outline" onClick={retryDetail}>
                Retry
              </RequestAction>
            ) : null}
            {approval?.responseCapability === "live"
              ? dashboardApprovalOptions(approval.options).map((option) => (
                  <RequestAction
                    key={option.decision}
                    variant={option.decision === "accept" ? "default" : "outline"}
                    disabled={disabled}
                    aria-description={option.warning}
                    onClick={() =>
                      send(
                        { type: "approval", decision: option.decision },
                        `“${option.label}”`,
                        option,
                      )
                    }
                  >
                    {option.label}
                  </RequestAction>
                ))
              : null}
            {canReply ? (
              <RequestAction
                variant="outline"
                disabled={replyDisabled}
                onClick={() => setReply(reply === null ? unsentReply : null)}
                aria-expanded={reply !== null}
              >
                <ReplyIcon aria-hidden />
                Reply
              </RequestAction>
            ) : null}
            {openChat}
          </div>
        )}
        {reply !== null && canReply ? (
          <form
            className="flex min-w-0 flex-col items-start gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const text = reply.trim();
              if (!text) return;
              send({ type: "reply", text }, "the reply");
              setReply(null);
            }}
          >
            <Textarea
              aria-label="Reply"
              value={reply}
              disabled={replyDisabled}
              onChange={(event) => setReply(event.target.value)}
            />
            <RequestAction
              type="submit"
              variant="outline"
              disabled={replyDisabled || !reply.trim()}
            >
              Send
            </RequestAction>
          </form>
        ) : null}
        {approval || question ? (
          <>
            <SendStatus
              status={answerStatus}
              outcome={answer}
              unconfirmed="Couldn’t confirm the response."
              disabled={!canOperate}
              onRetry={retry}
            />
            <SendStatus
              status={replyStatus}
              outcome={lastReply}
              unconfirmed="Couldn’t confirm the reply."
              disabled={!canOperate}
              onRetry={retry}
            />
          </>
        ) : null}
        {approval && lastReply?.status === "sent" ? (
          <p className="text-xs text-muted-foreground" role="status">
            {"Reply sent "}
            <ClockTime at={lastReply.at} />
            {". The agent reads it when this turn ends."}
          </p>
        ) : null}
      </div>
    </article>
  );
}

function SendStatus({
  status,
  outcome,
  unconfirmed,
  disabled,
  onRetry,
}: {
  readonly status: RequestOutcome["status"] | undefined;
  readonly outcome: RequestOutcome | undefined;
  readonly unconfirmed: string;
  readonly disabled: boolean;
  readonly onRetry: (outcome: RequestOutcome) => void;
}) {
  if (!outcome) return null;
  if (status === "sending") {
    return (
      <span className="text-xs text-muted-foreground" role="status">
        Sending…
      </span>
    );
  }
  if (status !== "failed" && status !== "unconfirmed") return null;
  return (
    <div className={requestActionsClass}>
      <p className="text-xs text-destructive-foreground wrap-anywhere" role="alert">
        {status === "unconfirmed"
          ? unconfirmed
          : `Couldn’t send ${outcome.label ?? ""}. ${outcome.error ?? ""}`}
      </p>
      <RequestAction variant="outline" disabled={disabled} onClick={() => onRetry(outcome)}>
        Retry
      </RequestAction>
    </div>
  );
}
