/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon } from "lucide-react";
import { createContext, useContext, type ReactNode } from "react";

import { readProject, readThreadShell } from "../state/entities";
import { useEnvironmentScope } from "../state/session";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { buildThreadRouteParams } from "../threadRoutes";
import {
  DecisionCard,
  DecisionFeedTrouble,
  HandoffRefused,
  useDecisionQueue,
  usePendingSends,
  writePendingSend,
  type DecisionHandoff,
  type DecisionCardView,
  type DecisionQueueActions,
  type OpenDecisionCard,
  type PendingSend,
} from "./decisionQueue";
import { offerUndo } from "./dismissals";
import { isSettled, spaceHolds, type Space } from "./model";
import { settleCommand, writeOutcome } from "./requestOutcomes";

const WorkspaceDecisions = createContext<ReturnType<typeof useDecisionQueue> | null>(null);

export function WorkspaceDecisionsProvider({ children }: { readonly children: ReactNode }) {
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  async function sendHandoff({ scope, clientRequestId, text }: DecisionHandoff) {
    const environmentId = EnvironmentId.make(scope.environmentId);
    const threadRef = scopeThreadRef(environmentId, ThreadId.make(scope.threadId));
    const project = readProject(scopeProjectRef(environmentId, ProjectId.make(scope.projectId)));
    const thread = readThreadShell(threadRef);
    if (
      !project ||
      project.archivedAt != null ||
      !thread ||
      isSettled(thread) ||
      thread.projectId !== project.id ||
      thread.archivedAt != null ||
      thread.deletedAt != null
    ) {
      throw new Error("Thread unavailable");
    }
    const messageId = MessageId.make(clientRequestId);
    const { status } = await settleCommand(() =>
      startTurn({
        environmentId,
        input: {
          commandId: CommandId.make(clientRequestId),
          threadId: thread.id,
          message: { messageId, role: "user", text, attachments: [] },
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
          ...(thread.modelSelection ? { modelSelection: thread.modelSelection } : {}),
          dispatchMode: "queue",
          resendUntilAnswered: true,
        },
      }),
    );
    if (status !== "sent") {
      const message = "Couldn’t send message";
      throw status === "rejected" ? new HandoffRefused({ message }) : new Error(message);
    }
    return { messageId };
  }
  const queue = useDecisionQueue({
    feedPath: import.meta.env.VITE_WORKSPACE_DECISIONS_PATH,
    feedbackPath: import.meta.env.VITE_WORKSPACE_DECISION_FEEDBACK_PATH,
    sendHandoff,
  });
  return <WorkspaceDecisions.Provider value={queue}>{children}</WorkspaceDecisions.Provider>;
}

export function useHiddenDecisions() {
  const queue = useContext(WorkspaceDecisions);
  return { count: queue?.hiddenCount ?? 0, showAll: queue?.showHidden };
}

/** Keeps why a card was dismissed, on this device and in the feed. */
export function useDismissals() {
  return useContext(WorkspaceDecisions);
}

export function WorkspaceDecisionTrouble() {
  const queue = useContext(WorkspaceDecisions);
  return queue && <DecisionFeedTrouble {...queue.trouble} />;
}

export function useWorkspaceDecisions(spaces: readonly Space[]) {
  const queue = useContext(WorkspaceDecisions);
  const decisions = [];
  let complete = !queue || (queue.loaded && !queue.trouble.outOfDate);
  if (queue)
    for (const card of queue.cards) {
      const space = spaces.find((candidate) => spaceHolds(candidate, card.scope));
      const ref = scopeThreadRef(
        EnvironmentId.make(card.scope.environmentId),
        ThreadId.make(card.scope.threadId),
      );
      const thread = readThreadShell(ref);
      if (thread && (isSettled(thread) || thread.archivedAt != null || thread.deletedAt != null))
        continue;
      if (!thread || !space || thread.projectId !== card.scope.projectId) {
        if (card.status === "open") complete = false;
        continue;
      }
      decisions.push({ card, space, thread, actions: queue.actions });
    }
  return { decisions, complete };
}

/** Replies that may not have arrived, by the key of a card that is no longer shown. */
export function useUnsentDecisionReplies(shown: readonly { readonly card: DecisionCardView }[]) {
  const queue = useContext(WorkspaceDecisions);
  const sends = usePendingSends();
  // Until the feed is read, a reply shown here may still have its card.
  if (!queue?.loaded && !queue?.trouble.outOfDate) return [];
  const keys = new Set(shown.map(({ card }) => card.key));
  return Object.entries(sends).filter(([key]) => !keys.has(key));
}

export function UnsentDecisionReply({
  cardKey,
  send: { text, scope, refused },
}: {
  readonly cardKey: string;
  readonly send: PendingSend;
}) {
  const ref =
    scope && scopeThreadRef(EnvironmentId.make(scope.environmentId), ThreadId.make(scope.threadId));
  const title = (ref && readThreadShell(ref)?.title) ?? "Unsent reply";
  return (
    <article aria-label={title} data-decision-card="">
      <header>
        <h3>{title}</h3>
      </header>
      <div data-decision-body="">
        <p role="alert">
          {refused ? "Couldn’t send the reply." : "Couldn’t confirm the reply was sent."}
        </p>
        <p data-decision-draft="">{text}</p>
        <div data-decision-actions="">
          {ref && (
            <Link to="/$environmentId/$threadId" params={buildThreadRouteParams(ref)}>
              Open chat
            </Link>
          )}
          <button type="button" onClick={() => writePendingSend(cardKey, null)}>
            Discard reply
          </button>
        </div>
      </div>
    </article>
  );
}

export function ProjectDecision({
  card,
  space,
  actions,
  focused,
  threadLabel,
  mark,
}: {
  readonly card: DecisionCardView;
  readonly space: Space;
  readonly actions: DecisionQueueActions;
  readonly focused?: boolean;
  readonly threadLabel: string;
  readonly mark: ReactNode;
}) {
  const dismissals = useDismissals();
  const environmentId = EnvironmentId.make(card.scope.environmentId);
  const canSend = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const threadRef = scopeThreadRef(environmentId, ThreadId.make(card.scope.threadId));
  const setAside = (open: OpenDecisionCard, status: "dismissed" | "handled") => {
    const { scope, key, title, candidate } = open;
    writeOutcome(key, {
      ref: threadRef,
      project: { environmentId, projectId: ProjectId.make(scope.projectId) },
      title,
      kind: "suggestion",
      since: String(candidate.askedAt),
      status,
    });
    offerUndo(status === "dismissed" ? "Dismissed" : "Marked handled", () => {
      writeOutcome(key, null);
      dismissals?.restore(new Set([key]));
    });
  };
  return (
    <DecisionCard
      card={card}
      actions={{
        ...actions,
        dismiss(open, reason, note) {
          actions.dismiss(open, reason, note);
          setAside(open, "dismissed");
        },
        markHandled(open) {
          actions.markHandled(open);
          setAside(open, "handled");
        },
      }}
      projectMark={mark}
      projectLabel={space.project.title}
      threadLabel={threadLabel}
      focused={focused ?? false}
      canSend={canSend}
      threadLink={
        <Link to="/$environmentId/$threadId" params={buildThreadRouteParams(threadRef)}>
          {card.status === "sent" ? (
            <>
              View
              <ArrowUpRightIcon aria-hidden />
            </>
          ) : (
            "Open chat"
          )}
        </Link>
      }
    />
  );
}
