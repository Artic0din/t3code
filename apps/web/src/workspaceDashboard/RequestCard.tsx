import {
  type AtomCommandResult,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type ProviderApprovalOption,
  AuthOrchestrationOperateScope,
  CommandId,
  OrchestrationV2DispatchCommandError,
} from "@t3tools/contracts";
import type { RequestNominee } from "./RequestQueue";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";

import { canSnooze } from "@t3tools/client-runtime/state/thread-settled";
import { Link } from "@tanstack/react-router";

import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";

import { T, useGT, useMessages } from "gt-react";

import { CheckIcon, ChevronRightIcon, CircleSlashIcon, ReplyIcon } from "lucide-react";

import { useRef, useState } from "react";

import { CompactTime } from "./CompactTime";
import { ProjectFavicon } from "../components/ProjectFavicon";
import { requestConfirmDialog } from "../confirmDialog";
import { RequestAction } from "./RequestAction";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../components/ui/menu";

import { toastManager } from "../components/ui/toast";
import { Textarea } from "../components/ui/textarea";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";

import { randomUUID } from "../lib/utils";
import {
  environmentThreadDetails,
  environmentThreadStateAtom,
  threadEnvironment,
} from "../state/threads";

import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { useHiddenRequests } from "./hiddenRequests";
import { requestKey } from "./model";
import { dashboardApprovalOptions, ApprovalDetails } from "./RequestApproval";

import { QuestionFields } from "./RequestQuestion";
import { SnoozeRequest } from "./RequestSnooze";
import { requestActionsClass } from "./requestStyles";

type RequestCommand = (
  commandId: CommandId,
  signal: AbortSignal,
) => Promise<AtomCommandResult<unknown, unknown>>;

type ResponseState =
  | { readonly status: "ready" | "submitting" | "sent" }
  | { readonly status: "error"; readonly message: string }
  | {
      readonly status: "unconfirmed";
      readonly command: RequestCommand;
      readonly commandId: CommandId;
    };

const emptyThreadStateAtom = Atom.make(AsyncResult.success(EMPTY_ENVIRONMENT_THREAD_STATE));

const noPendingRequestsAtom = Atom.make<PendingThreadRequests | null>(null);

const RESPONSE_TIMEOUT_MS = 15_000;

const isDispatchError = Schema.is(OrchestrationV2DispatchCommandError);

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
  const gt = useGT();
  const m = useMessages();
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
  const canReply =
    approval?.responseCapability === "live" &&
    approval.supportsFeedback &&
    (approval.options?.some((option) => option.decision === "decline") ?? true);
  const canOperate = useEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope);
  const respondToApproval = useAtomCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const respondToUserInput = useAtomCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const dismissUserInput = useAtomCommand(threadEnvironment.dismissUserInput, {
    reportFailure: false,
  });
  const [response, setResponse] = useState<ResponseState>({ status: "ready" });
  const [reply, setReply] = useState<string | null>(null);
  const responseLocked = useRef(false);
  const { hide } = useHiddenRequests();
  function dismiss() {
    const key = requestKey(request);
    hide(key);
    const id = toastManager.add({
      type: "info",
      title: gt`Dismissed`,
      description: gt`The chat is still waiting for you.`,
      actionProps: {
        children: gt`Undo`,
        onClick: () => {
          toastManager.close(id);
          hide(key, 0);
        },
      },
    });
  }
  const disabled =
    !canOperate ||
    response.status === "submitting" ||
    response.status === "unconfirmed" ||
    response.status === "sent";

  async function submit(
    command: RequestCommand,
    option?: ProviderApprovalOption,
    retryId?: CommandId,
  ) {
    if (!canOperate || (disabled && retryId === undefined) || responseLocked.current) return;
    responseLocked.current = true;
    const fail = (error: unknown) => {
      const fallback = gt`Couldn’t send the response.`;
      setResponse({ status: "error", message: thrownErrorMessage(error, m) ?? fallback });
    };

    if (option && (option.decision === "acceptAlways" || option.warning)) {
      try {
        const confirmed = await requestConfirmDialog(
          option.warning ?? gt`Allow this request permanently?`,
          { initialFocus: "cancel" },
        );
        if (!confirmed) {
          responseLocked.current = false;
          return;
        }
      } catch (error) {
        responseLocked.current = false;
        fail(error);
        return;
      }
    }

    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      responseLocked.current = false;
      if (retryId === undefined) {
        fail(new Error(gt`This connection cannot change threads or projects.`));
      }
      return;
    }

    const commandId = retryId ?? CommandId.make(randomUUID());
    setResponse({ status: "submitting" });
    const signal = AbortSignal.timeout(RESPONSE_TIMEOUT_MS);
    const result = await command(commandId, signal);
    responseLocked.current = false;
    if (result._tag === "Success") {
      setResponse({ status: "sent" });
      toastManager.add({ type: "success", title: gt`Handed off` });
      return;
    }

    const error = squashAtomCommandFailure(result);
    // A failed reconnect cannot resolve the first attempt. Replay only that payload until the host answers.
    if (isAtomCommandOutcomeUnknown(result) || (retryId !== undefined && !isDispatchError(error))) {
      setResponse({ status: "unconfirmed", command, commandId });
    } else {
      fail(error);
    }
  }

  const showSent = response.status === "sent" && (approval !== undefined || question !== undefined);
  const openChat = (
    <RequestAction
      variant="outline"
      render={<Link to="/$environmentId/$threadId" params={buildThreadRouteParams(ref)} />}
    >
      <T>Open chat</T>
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
        <Menu>
          <MenuTrigger
            render={
              <button
                type="button"
                data-workspace-request-utility=""
                aria-label={gt`Dismiss`}
                disabled={response.status === "submitting"}
              />
            }
          >
            <CircleSlashIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup>
            {[gt`Already handled`, gt`Stale suggestion`, gt`Not relevant`, gt`Wrong context`].map(
              (reason) => (
                <MenuItem
                  key={reason}
                  onClick={() => {
                    if (!canOperate || !question?.dismissible) {
                      dismiss();
                      return;
                    }
                    void submit((commandId, signal) =>
                      dismissUserInput(
                        { environmentId, input: { commandId, threadId, requestId } },
                        { signal },
                      ),
                    );
                  }}
                >
                  {reason}
                </MenuItem>
              ),
            )}
          </MenuPopup>
        </Menu>
        <button
          type="button"
          data-workspace-request-utility=""
          aria-label={gt`Mark handled`}
          disabled={response.status === "submitting"}
          onClick={dismiss}
        >
          <CheckIcon aria-hidden />
        </button>
      </header>
      <div data-workspace-request-body="">
        <p data-workspace-request-meta="">
          <span>{request.project.title}</span>
          <ChevronRightIcon aria-hidden />
          {request.kind === "approval" ? <T>needs your ok</T> : <T>asked a question</T>}
        </p>
        {request.parentTitle ? (
          <p className="text-xs text-muted-foreground wrap-anywhere">
            {gt`Parent chat: ${{ title: request.parentTitle }}`}
          </p>
        ) : null}
        {!approval && !question && !request.chatOnly && response.status !== "sent" ? (
          detailState === "loading" ? (
            <p className="text-xs text-muted-foreground" role="status">
              <T>Loading…</T>
            </p>
          ) : (
            <p className="text-xs text-muted-foreground" role="alert">
              {detailState === "error" ? (
                <T>Could not load this thread</T>
              ) : (
                <T>This request is no longer available.</T>
              )}
            </p>
          )
        ) : null}
        {approval ? <ApprovalDetails approval={approval} /> : null}
        {question && question.questions.length > 0 ? (
          <QuestionFields
            request={question}
            disabled={disabled}
            openChat={openChat}
            onSend={(answers) => {
              void submit((commandId, signal) =>
                respondToUserInput(
                  {
                    environmentId,
                    input: { commandId, threadId, requestId, answers },
                  },
                  { signal },
                ),
              );
            }}
          />
        ) : (
          <div className={requestActionsClass}>
            {!approval && !question && detailState === "error" ? (
              <RequestAction variant="outline" onClick={retryDetail}>
                <T>Retry</T>
              </RequestAction>
            ) : null}
            {!showSent && approval?.responseCapability === "live"
              ? dashboardApprovalOptions(approval.options, m).map((option) => (
                  <RequestAction
                    key={option.decision}
                    variant={option.decision === "accept" ? "default" : "outline"}
                    disabled={disabled}
                    aria-description={option.warning}
                    onClick={() =>
                      void submit(
                        (commandId, signal) =>
                          respondToApproval(
                            {
                              environmentId,
                              input: { commandId, threadId, requestId, decision: option.decision },
                            },
                            { signal },
                          ),
                        option,
                      )
                    }
                  >
                    {option.label}
                  </RequestAction>
                ))
              : null}
            {!showSent && canReply ? (
              <RequestAction
                variant="outline"
                disabled={disabled}
                onClick={() => setReply(reply === null ? "" : null)}
                aria-expanded={reply !== null}
              >
                <ReplyIcon aria-hidden />
                <T>Reply</T>
              </RequestAction>
            ) : null}
            {openChat}
          </div>
        )}
        {!showSent && reply !== null && canReply ? (
          <form
            className="flex min-w-0 flex-col items-start gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!reply.trim()) return;
              void submit((commandId, signal) =>
                respondToApproval(
                  {
                    environmentId,
                    input: {
                      commandId,
                      threadId,
                      requestId,
                      decision: "decline",
                      feedback: reply.trim(),
                    },
                  },
                  { signal },
                ),
              );
            }}
          >
            <Textarea
              aria-label={gt`Reply`}
              value={reply}
              disabled={disabled}
              onChange={(event) => setReply(event.target.value)}
            />
            <RequestAction type="submit" variant="outline" disabled={disabled || !reply.trim()}>
              <T>Decline and reply</T>
            </RequestAction>
          </form>
        ) : null}
        {response.status === "error" ? (
          <p className="text-xs text-destructive-foreground wrap-anywhere" role="alert">
            {response.message}
          </p>
        ) : null}
        {response.status === "unconfirmed" && (approval || question) ? (
          <div className={requestActionsClass}>
            <p className="text-xs text-destructive-foreground wrap-anywhere" role="alert">
              <T>Couldn’t confirm the response.</T>
            </p>
            <RequestAction
              variant="outline"
              disabled={!canOperate}
              onClick={() => void submit(response.command, undefined, response.commandId)}
            >
              <T>Retry</T>
            </RequestAction>
          </div>
        ) : null}
        {showSent ? (
          <span
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
            role="status"
          >
            <CheckIcon aria-hidden className="size-3.5" />
            <T>Sent</T>
          </span>
        ) : null}
        {response.status === "submitting" ? (
          <span className="text-xs text-muted-foreground" role="status">
            <T>Sending…</T>
          </span>
        ) : null}
      </div>
    </article>
  );
}
