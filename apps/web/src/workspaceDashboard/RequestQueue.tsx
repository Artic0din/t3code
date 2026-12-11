import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { canSnooze } from "@t3tools/client-runtime/state/thread-settled";
import { Link } from "@tanstack/react-router";
import {
  AuthOrchestrationOperateScope,
  CommandId,
  OrchestrationV2DispatchCommandError,
  type ProviderApprovalOption,
} from "@t3tools/contracts";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  fullAccessOverrideExplanation,
  seedUserInputDraftAnswers,
  type PendingThreadRequests,
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { T, msg, useGT, useMessages } from "gt-react";
import {
  BellIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleSlashIcon,
  ReplyIcon,
  TerminalIcon,
} from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";

import { RelativeTime } from "../components/RelativeTime";
import { ApprovalText } from "../components/chat/ApprovalText";
import { ProjectFavicon } from "../components/ProjectFavicon";
import { requestConfirmDialog } from "../confirmDialog";
import { PushHooksApprovalDetails } from "../components/chat/PushHooksApprovalDetails";
import { Button } from "../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../components/ui/menu";
import { toastManager } from "../components/ui/toast";
import { resolveSnoozePresets } from "../components/Sidebar.snooze";
import { useClientSettings } from "../hooks/useSettings";
import { useNowMinute } from "../hooks/useNowMinute";
import { useThreadActions } from "../hooks/useThreadActions";
import { Textarea } from "../components/ui/textarea";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { randomUUID } from "../lib/utils";
import {
  EMPTY_THREAD_STATE_ATOM,
  environmentThreadDetails,
  environmentThreadStateAtom,
  threadEnvironment,
} from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { useHiddenRequests } from "./hiddenRequests";
import { requestKey, type Space } from "./model";

type RequestNominee = Space["waiting"][number];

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

const noPendingRequestsAtom = Atom.make<PendingThreadRequests | null>(null);
const RESPONSE_TIMEOUT_MS = 15_000;
const isDispatchError = Schema.is(OrchestrationV2DispatchCommandError);

const requestBriefClass =
  "min-w-0 rounded-lg border border-border bg-(--dashboard-inset) px-3 py-2.5 text-sm leading-relaxed wrap-anywhere";
const requestActionsClass = "flex min-w-0 flex-wrap items-center gap-1.5 wrap-anywhere";

function dashboardApprovalOptions(
  options: ThreadPendingApproval["options"],
  m: ReturnType<typeof useMessages>,
): readonly ProviderApprovalOption[] {
  const order = ["accept", "acceptForSession", "acceptAlways", "decline", "cancel"];
  if (options)
    return options.toSorted(
      (left, right) => order.indexOf(left.decision) - order.indexOf(right.decision),
    );
  return [
    {
      decision: "accept",
      label: m(msg({ context: "verb, response to an approval request" })`Approve`),
    },
    {
      decision: "decline",
      label: m(msg({ context: "verb, response to an approval request" })`Decline`),
    },
  ];
}

export function requestAnchor(request: RequestNominee) {
  return (
    "request-" +
    Array.from(requestKey(request), (character) => character.codePointAt(0)?.toString(16)).join("-")
  );
}

export function RequestQueue({
  requests,
  focusedRequest,
}: {
  readonly requests: readonly RequestNominee[];
  readonly focusedRequest?: string;
}) {
  const now = useNowMinute() + ":00.000Z";
  return (
    <ul data-workspace-request-queue="">
      {requests.map((request) => {
        const anchor = requestAnchor(request);
        return (
          <li key={anchor}>
            <RequestCard
              request={request}
              anchor={anchor}
              focused={focusedRequest === anchor}
              now={now}
            />
          </li>
        );
      })}
    </ul>
  );
}

function RequestCard({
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
    ? EMPTY_THREAD_STATE_ATOM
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
    <Button
      variant="outline"
      size="compact-multiline"
      render={<Link to="/$environmentId/$threadId" params={buildThreadRouteParams(ref)} />}
    >
      <T>Open chat</T>
    </Button>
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
          <RelativeTime compact timestamp={request.since} />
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
              <Button size="compact-multiline" variant="outline" onClick={retryDetail}>
                <T>Retry</T>
              </Button>
            ) : null}
            {!showSent && approval?.responseCapability === "live"
              ? dashboardApprovalOptions(approval.options, m).map((option) => (
                  <Button
                    key={option.decision}
                    variant={option.decision === "accept" ? "default" : "outline"}
                    size="compact-multiline"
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
                  </Button>
                ))
              : null}
            {!showSent && canReply ? (
              <Button
                variant="outline"
                size="compact-multiline"
                disabled={disabled}
                onClick={() => setReply(reply === null ? "" : null)}
                aria-expanded={reply !== null}
              >
                <ReplyIcon aria-hidden />
                <T>Reply</T>
              </Button>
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
            <Button
              type="submit"
              size="compact-multiline"
              variant="outline"
              disabled={disabled || !reply.trim()}
            >
              <T>Decline and reply</T>
            </Button>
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
            <Button
              variant="outline"
              size="compact-multiline"
              disabled={!canOperate}
              onClick={() => void submit(response.command, undefined, response.commandId)}
            >
              <T>Retry</T>
            </Button>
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

function SnoozeRequest({
  request,
  disabled,
  snoozesThread,
}: {
  readonly request: RequestNominee;
  readonly disabled: boolean;
  /** T3 refuses to snooze a thread that waits for an approval, so those hide on this device. */
  readonly snoozesThread: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const format = useClientSettings((settings) => settings.timestampFormat);
  const { snoozeThread } = useThreadActions();
  const { hide } = useHiddenRequests();
  const [presets, setPresets] = useState<ReturnType<typeof resolveSnoozePresets>>([]);
  return (
    <Menu
      onOpenChange={(open) => {
        if (open) setPresets(resolveSnoozePresets(new Date(), format, request.ref.environmentId));
      }}
    >
      <MenuTrigger
        render={
          <button
            type="button"
            data-workspace-request-utility=""
            aria-label={gt`Snooze`}
            disabled={disabled}
          />
        }
      >
        <BellIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup>
        {presets.map((preset) => (
          <MenuItem
            key={preset.id}
            onClick={async () => {
              if (!snoozesThread) {
                hide(requestKey(request), Date.parse(preset.snoozedUntil));
                return;
              }
              const result = await snoozeThread(request.ref, preset.snoozedUntil);
              if (result._tag === "Failure") {
                toastManager.add({
                  type: "error",
                  title: gt`Failed to snooze thread`,
                  description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "",
                });
              }
            }}
          >
            {preset.label}
            <span className="ms-auto text-muted-foreground">{preset.whenLabel}</span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

function ApprovalDetails({ approval }: { readonly approval: ThreadPendingApproval }) {
  const m = useMessages();
  const gt = useGT();
  if (
    !approval.appName &&
    !approval.pushHooks &&
    !approval.detail &&
    !approval.reason &&
    !approval.fullAccessOverride
  )
    return null;

  return (
    <div className={`${requestBriefClass} flex flex-col gap-2 text-muted-foreground`}>
      {approval.requestKind === "command" ? (
        <span data-workspace-request-label="">
          <TerminalIcon aria-hidden />
          <T>Run command</T>
        </span>
      ) : approval.appName ? (
        <span>{approval.appName}</span>
      ) : null}
      {approval.pushHooks ? (
        <PushHooksApprovalDetails pushHooks={approval.pushHooks} />
      ) : approval.detail ? (
        <ApprovalText
          text={approval.detail}
          label={gt`Approval details`}
          className={
            approval.requestKind === "command"
              ? "rounded-md bg-(--dashboard-band) px-2.75 py-2.25"
              : ""
          }
        />
      ) : null}
      {approval.reason ? <p>{approval.reason}</p> : null}
      {approval.fullAccessOverride ? (
        <p>{fullAccessOverrideExplanation(approval.fullAccessOverride, m)}</p>
      ) : null}
    </div>
  );
}

function QuestionFields({
  request,
  disabled,
  openChat,
  onSend,
}: {
  readonly request: ThreadPendingUserInput;
  readonly disabled: boolean;
  readonly openChat: ReactNode;
  readonly onSend: (answers: NonNullable<ReturnType<typeof buildPendingUserInputAnswers>>) => void;
}) {
  const gt = useGT();
  const promptId = useId();
  const [index, setIndex] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, PendingUserInputDraftAnswer>>(() =>
    seedUserInputDraftAnswers(request.questions, {}),
  );
  const [customQuestionId, setCustomQuestionId] = useState<string | null>(null);
  const question = request.questions[index];
  if (question === undefined) return openChat;
  const draft = Object.hasOwn(drafts, question.id) ? drafts[question.id] : undefined;
  const last = index === request.questions.length - 1;
  const answers = buildPendingUserInputAnswers(request.questions, drafts);
  const ready = buildPendingUserInputAnswers([question], drafts) !== null;
  const canSubmit = ready && (!last || answers !== null);
  const resumable = request.responseCapability !== "not_resumable";
  const setDraft = (value: PendingUserInputDraftAnswer) =>
    setDrafts((current) => ({ ...current, [question.id]: value }));
  const instant = last && index === 0 && !question.multiSelect;
  const canSkip = instant && question.required === false && canSubmit;
  const showCustom =
    question.allowCustomAnswer !== false &&
    (question.options.length === 0 ||
      question.initialAnswer !== undefined ||
      customQuestionId === question.id ||
      Boolean(draft?.customAnswer));

  return (
    <form
      className="min-w-0"
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled || !canSubmit || !resumable) return;
        if (!last) setIndex(index + 1);
        else if (answers !== null) onSend(answers);
      }}
    >
      <fieldset className="min-w-0 space-y-3" aria-labelledby={promptId} disabled={disabled}>
        <div className={requestBriefClass}>
          {question.header && question.header !== question.question ? (
            <p data-workspace-request-label="">{question.header}</p>
          ) : null}
          {request.questions.length > 1 ? (
            <p data-workspace-request-label="">{gt`Question ${{ index: index + 1 }} of ${{ total: request.questions.length }}`}</p>
          ) : null}
          <p id={promptId} className="font-normal">
            {question.question}
          </p>
        </div>
        {resumable ? (
          <>
            <div className={requestActionsClass}>
              {question.options.map((option, optionIndex) => {
                const value = option.value ?? option.label;
                const description =
                  option.description === option.label ? undefined : option.description;
                const selected = isPendingUserInputOptionSelected(question, draft, value);
                return (
                  <div key={value} className="flex max-w-full flex-col gap-1 wrap-anywhere">
                    <Button
                      size="compact-multiline"
                      variant={
                        instant && optionIndex === 0
                          ? "default"
                          : selected
                            ? "secondary"
                            : "outline"
                      }
                      aria-pressed={instant ? undefined : selected}
                      aria-description={description}
                      onClick={() => {
                        const next = togglePendingUserInputOptionSelection(
                          question,
                          instant ? undefined : draft,
                          value,
                        );
                        if (!instant) {
                          setDraft(next);
                          return;
                        }
                        const answer = buildPendingUserInputAnswers(request.questions, {
                          [question.id]: next,
                        });
                        if (answer !== null) onSend(answer);
                      }}
                    >
                      {selected ? <CheckIcon aria-hidden /> : null}
                      {option.label}
                    </Button>
                    {option.preview ? <ApprovalText text={option.preview} /> : null}
                  </div>
                );
              })}
              {question.allowCustomAnswer !== false && !showCustom ? (
                <Button
                  size="compact-multiline"
                  variant="outline"
                  onClick={() => setCustomQuestionId(question.id)}
                >
                  <ReplyIcon aria-hidden />
                  <T>Other…</T>
                </Button>
              ) : null}
              {instant && !showCustom && !canSkip ? openChat : null}
            </div>
            {showCustom ? (
              <Textarea
                aria-label={gt`Your answer`}
                value={draft?.customAnswer ?? ""}
                onChange={(event) =>
                  setDraft(setPendingUserInputCustomAnswer(question, draft, event.target.value))
                }
              />
            ) : null}
          </>
        ) : null}
        {!instant || showCustom || canSkip || !resumable ? (
          <div className={requestActionsClass}>
            {resumable ? (
              <>
                <Button
                  type="submit"
                  size="compact-multiline"
                  variant={canSubmit && (!canSkip || showCustom) ? "default" : "outline"}
                  disabled={disabled || !canSubmit}
                >
                  {last ? <T>Send</T> : <T>Next</T>}
                </Button>
                {index > 0 ? (
                  <Button
                    size="compact-multiline"
                    variant="outline"
                    onClick={() => setIndex(index - 1)}
                  >
                    <T>Back</T>
                  </Button>
                ) : null}
              </>
            ) : null}
            {openChat}
          </div>
        ) : null}
      </fieldset>
    </form>
  );
}
