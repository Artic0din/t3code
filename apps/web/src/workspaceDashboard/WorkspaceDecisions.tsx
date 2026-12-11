/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  CommandId,
  EnvironmentId,
  MessageId,
  OrchestrationV2DispatchCommandError,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon } from "lucide-react";
import * as Schema from "effect/Schema";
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
  type DecisionHandoff,
  type DecisionCardView,
  type DecisionQueueActions,
  type OpenDecisionCard,
} from "./decisionQueue";
import { offerUndo } from "./dismissals";
import { spaceHolds, type Space } from "./model";
import { writeOutcome } from "./requestOutcomes";

const isDispatchError = Schema.is(OrchestrationV2DispatchCommandError);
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
    if (result._tag === "Failure") {
      const message = "Couldn’t send message";
      throw isDispatchError(squashAtomCommandFailure(result))
        ? new HandoffRefused({ message })
        : new Error(message);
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
