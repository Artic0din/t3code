import {
  type ThreadPendingUserInput,
  seedUserInputDraftAnswers,
} from "@t3tools/client-runtime/state/thread-requests";
import { type ReactNode, useId, useState } from "react";
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";

import { T, useGT } from "gt-react";

import { CheckIcon, ReplyIcon } from "lucide-react";

import { ApprovalText } from "../components/chat/ApprovalText";
import { RequestAction } from "./RequestAction";
import { Textarea } from "../components/ui/textarea";
import { requestBriefClass, requestActionsClass } from "./requestStyles";

export function QuestionFields({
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
                    <RequestAction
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
                    </RequestAction>
                    {option.preview ? <ApprovalText text={option.preview} /> : null}
                  </div>
                );
              })}
              {question.allowCustomAnswer !== false && !showCustom ? (
                <RequestAction variant="outline" onClick={() => setCustomQuestionId(question.id)}>
                  <ReplyIcon aria-hidden />
                  <T>Other…</T>
                </RequestAction>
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
                <RequestAction
                  type="submit"
                  variant={canSubmit && (!canSkip || showCustom) ? "default" : "outline"}
                  disabled={disabled || !canSubmit}
                >
                  {last ? <T>Send</T> : <T>Next</T>}
                </RequestAction>
                {index > 0 ? (
                  <RequestAction variant="outline" onClick={() => setIndex(index - 1)}>
                    <T>Back</T>
                  </RequestAction>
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
