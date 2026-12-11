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
import { createContext, useContext, type ReactNode } from "react";

import { readProject, readThreadShell } from "../state/entities";
import { useEnvironmentScope } from "../state/session";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { buildThreadRouteParams } from "../threadRoutes";
import {
  DecisionCard,
  DecisionFeedTrouble,
  useDecisionQueue,
  type DecisionHandoff,
  type DecisionCardView,
  type DecisionQueueActions,
} from "./decisionQueue";
import { spaceHolds, type Space } from "./model";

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
      thread.projectId !== project.id ||
      thread.archivedAt != null ||
      thread.deletedAt != null
    ) {
      throw new Error("Thread unavailable");
    }
    const messageId = MessageId.make(clientRequestId);
    const result = await startTurn({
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
    });
    if (result._tag === "Failure") throw new Error("Couldn’t send message");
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

export function WorkspaceDecisionTrouble() {
  const queue = useContext(WorkspaceDecisions);
  return queue && <DecisionFeedTrouble {...queue.trouble} />;
}

export function useWorkspaceDecisions(spaces: readonly Space[]) {
  const queue = useContext(WorkspaceDecisions);
  return (
    queue?.cards.flatMap((card) => {
      const space = spaces.find((candidate) => spaceHolds(candidate, card.scope));
      if (!space) return [];
      const ref = scopeThreadRef(
        EnvironmentId.make(card.scope.environmentId),
        ThreadId.make(card.scope.threadId),
      );
      const thread = readThreadShell(ref);
      if (
        !thread ||
        thread.projectId !== card.scope.projectId ||
        thread.archivedAt != null ||
        thread.deletedAt != null
      )
        return [];
      return [{ card, space, thread, actions: queue.actions }];
    }) ?? []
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
  const environmentId = EnvironmentId.make(card.scope.environmentId);
  const canSend = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const threadRef = scopeThreadRef(environmentId, ThreadId.make(card.scope.threadId));
  return (
    <DecisionCard
      card={card}
      actions={actions}
      projectMark={mark}
      projectLabel={space.project.title}
      threadLabel={threadLabel}
      focused={focused ?? false}
      canSend={canSend}
      threadLink={
        <Link to="/$environmentId/$threadId" params={buildThreadRouteParams(threadRef)}>
          Open chat
        </Link>
      }
    />
  );
}
