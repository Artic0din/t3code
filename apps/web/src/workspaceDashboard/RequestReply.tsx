/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";

import { toastManager } from "../components/ui/toast";
import { readThreadShell } from "../state/entities";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { RequestAction } from "./RequestAction";
import { sendOnce, useSendStatus, writeOutcome, type RequestOutcome } from "./requestOutcomes";
import { RequestOutcomeCard } from "./RequestReceipt";
import { requestActionsClass, requestBriefClass } from "./requestStyles";

/** Sends a message to a request's chat, whether or not the request still waits. */
export function useSendReply() {
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  return (
    key: string,
    { ref, project, title, since }: Pick<RequestOutcome, "ref" | "project" | "title" | "since">,
    text: string,
    seen: number | undefined,
  ) => {
    const { environmentId, threadId } = ref;
    const thread = readThreadShell(ref);
    if (!thread || thread.archivedAt !== null || thread.deletedAt !== null) {
      toastManager.add({
        type: "error",
        title: "Couldn’t send the reply",
        description: "Its chat is no longer available.",
      });
      return;
    }
    void sendOnce({
      key,
      request: { ref, project, title, since, kind: "reply" },
      seen,
      payload: { type: "reply", text },
      label: "the reply",
      isOpen: () => readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
      run: ({ commandId, messageId }, signal) =>
        startTurn(
          {
            environmentId,
            input: {
              commandId,
              threadId,
              message: { messageId, role: "user", text, attachments: [] },
              runtimeMode: thread.runtimeMode,
              interactionMode: thread.interactionMode,
              ...(thread.modelSelection ? { modelSelection: thread.modelSelection } : {}),
              // A message sent now would make T3 decline the approval, so it waits for the turn to end.
              dispatchMode: "queue",
            },
          },
          { signal },
        ),
    });
  };
}

/** What became of an answer or reply that isn't sent yet. */
export function SendStatus({
  status,
  outcome,
  unconfirmed,
  disabled,
  onRetry,
  onDiscard,
}: {
  readonly status: RequestOutcome["status"] | undefined;
  readonly outcome: RequestOutcome | undefined;
  readonly unconfirmed: string;
  readonly disabled: boolean;
  readonly onRetry: (outcome: RequestOutcome) => void;
  readonly onDiscard?: () => void;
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
      {onDiscard ? (
        <RequestAction variant="outline" onClick={onDiscard}>
          Discard reply
        </RequestAction>
      ) : null}
    </div>
  );
}

/** A reply that never arrived, after its request stopped waiting. */
export function UnsentReply({
  outcome,
  anchor,
  focused,
}: {
  readonly outcome: RequestOutcome & { readonly key: string };
  readonly anchor: string;
  readonly focused: boolean;
}) {
  const { key, ref, payload } = outcome;
  const canOperate = useEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope);
  const status = useSendStatus(key, outcome);
  const sendReply = useSendReply();
  const text = payload?.type === "reply" ? payload.text : "";
  return (
    <RequestOutcomeCard outcome={outcome} anchor={anchor} focused={focused}>
      <p className={requestBriefClass + " whitespace-pre-wrap"}>{text}</p>
      <SendStatus
        status={status}
        outcome={outcome}
        unconfirmed="Couldn’t confirm the reply."
        disabled={!canOperate}
        onRetry={() => sendReply(key, outcome, text, outcome.at)}
        onDiscard={() => writeOutcome(key, null)}
      />
      <div className={requestActionsClass}>
        <RequestAction
          variant="outline"
          render={<Link to="/$environmentId/$threadId" params={buildThreadRouteParams(ref)} />}
        >
          Open chat
        </RequestAction>
      </div>
    </RequestOutcomeCard>
  );
}
