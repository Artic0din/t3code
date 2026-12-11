import { useAtomValue } from "@effect/atom-react";
import { canSnooze } from "@t3tools/client-runtime/state/thread-settled";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { Link } from "@tanstack/react-router";
import { AuthOrchestrationOperateScope, type ProviderApprovalOption } from "@t3tools/contracts";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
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
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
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
import { useEnvironmentScope } from "../state/session";
import { environmentThreadDetails, threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { buildThreadRouteParams } from "../threadRoutes";
import type { Space } from "./model";

type RequestNominee = Space["waiting"][number];

type ResponseState =
  | { readonly status: "ready" | "submitting" | "sent" }
  | { readonly status: "error"; readonly message: string };

const requestBriefClass =
  "min-w-0 rounded-lg border border-border bg-(--dashboard-inset) px-3 py-2.5 text-sm leading-relaxed wrap-anywhere";
const requestActionsClass = "flex min-w-0 flex-wrap items-center gap-2 wrap-anywhere";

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
    Array.from(threadKey(request.ref), (character) => character.codePointAt(0)?.toString(16)).join(
      "-",
    )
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
      {requests.map((request) => (
        <li key={JSON.stringify([threadKey(request.ref), request.requestId])}>
          <RequestCard
            request={request}
            focused={focusedRequest === requestAnchor(request)}
            now={now}
          />
        </li>
      ))}
    </ul>
  );
}

function RequestCard({
  request,
  focused,
  now,
}: {
  readonly request: RequestNominee;
  readonly focused: boolean;
  readonly now: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const { ref, requestId } = request;
  const pending = useAtomValue(environmentThreadDetails.pendingRequestsAtom(ref));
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
  const respondToApproval = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const respondToUserInput = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const dismissUserInput = useOrchestrationCommand(threadEnvironment.dismissUserInput, {
    reportFailure: false,
  });
  const [response, setResponse] = useState<ResponseState>({ status: "ready" });
  const [reply, setReply] = useState<string | null>(null);
  const responseLocked = useRef(false);
  const disabled = !canOperate || response.status === "submitting" || response.status === "sent";

  async function submit(
    command: () => PromiseLike<
      | { readonly _tag: "Success" }
      | Extract<Awaited<ReturnType<typeof respondToApproval>>, { readonly _tag: "Failure" }>
    >,
    option?: ProviderApprovalOption,
  ) {
    if (disabled || responseLocked.current) return;
    responseLocked.current = true;
    const fail = (error: unknown) => {
      const fallback = gt`Couldn’t send the response.`;
      setResponse({ status: "error", message: thrownErrorMessage(error, m) ?? fallback });
      responseLocked.current = false;
    };
    try {
      if (option && (option.decision === "acceptAlways" || option.warning)) {
        const confirmed = await requestConfirmDialog(
          option.warning ?? gt`Allow this request permanently?`,
          { initialFocus: "cancel" },
        );
        if (!confirmed) {
          responseLocked.current = false;
          return;
        }
      }
      setResponse({ status: "submitting" });
      const result = await command();
      if (result._tag === "Success") {
        setResponse({ status: "sent" });
        toastManager.add({ type: "success", title: gt`Handed off` });
      } else fail(squashAtomCommandFailure(result));
    } catch (error) {
      fail(error);
    }
  }

  const { environmentId, threadId } = ref;
  const showSent = response.status === "sent" && (approval !== undefined || question !== undefined);
  const openChat = (
    <Button
      variant="outline"
      size="multiline"
      render={<Link to="/$environmentId/$threadId" params={buildThreadRouteParams(ref)} />}
    >
      <T>Open chat</T>
    </Button>
  );
  return (
    <article
      id={requestAnchor(request)}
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
        {canOperate && question && canSnooze(request.thread, { now }) ? (
          <SnoozeRequest request={request} disabled={disabled} />
        ) : null}
        {canOperate && question?.dismissible ? (
          <Menu>
            <MenuTrigger
              render={
                <button
                  type="button"
                  data-workspace-request-utility=""
                  aria-label={gt`Dismiss question`}
                  disabled={disabled}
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
                    onClick={() =>
                      void submit(() =>
                        dismissUserInput({
                          environmentId,
                          input: { threadId, requestId },
                        }),
                      )
                    }
                  >
                    {reason}
                  </MenuItem>
                ),
              )}
            </MenuPopup>
          </Menu>
        ) : null}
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
        {approval ? <ApprovalDetails approval={approval} /> : null}
        {question && question.questions.length > 0 ? (
          <QuestionFields
            request={question}
            disabled={disabled}
            openChat={openChat}
            onSend={(answers) => {
              void submit(() =>
                respondToUserInput({
                  environmentId,
                  input: { threadId, requestId, answers },
                }),
              );
            }}
          />
        ) : (
          <div
            className={`${requestActionsClass} [&>[data-slot=button]]:min-h-8 [&>[data-slot=button]]:max-w-full [&>[aria-haspopup]]:min-w-8`}
          >
            {!showSent && approval?.responseCapability === "live"
              ? dashboardApprovalOptions(approval.options, m).map((option) => (
                  <Button
                    key={option.decision}
                    variant={option.decision === "accept" ? "default" : "outline"}
                    size="sm-multiline"
                    disabled={disabled}
                    aria-description={option.warning}
                    onClick={() =>
                      void submit(async () => {
                        return respondToApproval({
                          environmentId,
                          input: { threadId, requestId, decision: option.decision },
                        });
                      }, option)
                    }
                  >
                    {option.label}
                  </Button>
                ))
              : null}
            {!showSent && canReply ? (
              <Button
                variant="outline"
                size="sm-multiline"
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
              void submit(() =>
                respondToApproval({
                  environmentId,
                  input: { threadId, requestId, decision: "decline", feedback: reply.trim() },
                }),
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
              size="sm-multiline"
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
}: {
  readonly request: RequestNominee;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const format = useClientSettings((settings) => settings.timestampFormat);
  const { snoozeThread } = useThreadActions();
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
                      size="multiline"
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
                  size="multiline"
                  variant="outline"
                  onClick={() => setCustomQuestionId(question.id)}
                >
                  <ReplyIcon aria-hidden />
                  <T>Other…</T>
                </Button>
              ) : null}
              {instant && !showCustom ? openChat : null}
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
        {!instant || showCustom || !resumable ? (
          <div className={requestActionsClass}>
            {resumable ? (
              <>
                <Button
                  type="submit"
                  size="multiline"
                  variant={canSubmit ? "default" : "outline"}
                  disabled={disabled || !canSubmit}
                >
                  {last ? <T>Send</T> : <T>Next</T>}
                </Button>
                {index > 0 ? (
                  <Button size="multiline" variant="outline" onClick={() => setIndex(index - 1)}>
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
