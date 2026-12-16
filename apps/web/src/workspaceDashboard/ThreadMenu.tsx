/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type ContextMenuSource,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useMessages } from "gt-react";
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";

import { canShareWithGuestAtom } from "../components/chat/guestShareAvailability";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../contextMenuSource";
import { useThreadActionMenu } from "../hooks/useThreadActionMenu";
import { readProject, readThreadShell } from "../state/entities";
import { readEnvironmentScope } from "../state/session";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useThreadSelectionStore } from "../threadSelectionStore";
import type { useThreadSelection } from "./useThreadSelection";

interface OpenMenu {
  readonly ref: ScopedThreadRef;
  readonly position: { readonly x: number; readonly y: number };
  readonly source: ContextMenuSource;
  readonly onRename: (() => void) | undefined;
}

type Selection = ReturnType<typeof useThreadSelection>;

const ThreadMenu = createContext<{
  readonly open: (menu: OpenMenu) => void;
  readonly clickRow: Selection["clickRow"];
}>({ open: () => {}, clickRow: () => {} });

/** T3's thread menu, hosted once for every row of the sidebar, or the one for a selection. */
export function ThreadMenuProvider({
  selection,
  children,
}: {
  readonly selection: Selection;
  readonly children: ReactNode;
}) {
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  function open(wanted: OpenMenu) {
    const { selectedThreadKeys } = useThreadSelectionStore.getState();
    if (!selectedThreadKeys.has(threadKey(wanted.ref))) setMenu(wanted);
    else void selection.openMenu(wanted.position, wanted.source);
  }
  return (
    <ThreadMenu value={{ open, clickRow: selection.clickRow }}>
      {children}
      {menu ? <ThreadMenuHost menu={menu} /> : null}
    </ThreadMenu>
  );
}

function ThreadMenuHost({ menu }: { readonly menu: OpenMenu }) {
  const thread = readThreadShell(menu.ref);
  const { openMenu } = useThreadActionMenu({
    threadRef: menu.ref,
    projectCwd: thread
      ? (readProject(scopeProjectRef(thread.environmentId, thread.projectId))?.workspaceRoot ??
        null)
      : null,
    onStartRename: menu.onRename,
    canShareWithGuest: useAtomValue(canShareWithGuestAtom(menu.ref.environmentId)),
  });
  const show = useEffectEvent(({ position, source }: OpenMenu) => openMenu(position, source));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- T3's menu hook takes the thread at render, so the menu opens one commit after the click that chose it
  useEffect(() => show(menu), [menu]);
  return null;
}

export function useThreadMenu(ref: ScopedThreadRef, onRename?: () => void) {
  const { open, clickRow } = useContext(ThreadMenu);
  const key = threadKey(ref);
  const isSelected = useThreadSelectionStore((store) => store.selectedThreadKeys.has(key));
  return {
    /** For the thread's row: selecting it, right-click, and the keyboard's menu key. */
    rowProps: {
      "data-thread-item": key,
      "data-selected": isSelected || undefined,
      onClick: (event: MouseEvent) => clickRow(event, ref),
      onContextMenu: (event: MouseEvent) => {
        event.preventDefault();
        open({
          ref,
          position: { x: event.clientX, y: event.clientY },
          source: contextMenuSourceOf(event),
          onRename,
        });
      },
      onKeyDown: openContextMenuFromKeyboard,
    },
    /** For the row's menu button. */
    openFrom: (event: MouseEvent) => {
      const bounds = event.currentTarget.getBoundingClientRect();
      open({
        ref,
        position: { x: bounds.left, y: bounds.bottom },
        source: contextMenuSourceOf(event),
        onRename,
      });
    },
  };
}

export function useRenameThread() {
  const m = useMessages();
  const updateMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  return async ({ environmentId, threadId }: ScopedThreadRef, title: string) => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    const result = await updateMetadata({ environmentId, input: { threadId, title } });
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Failed to rename thread",
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "An error occurred.",
      }),
    );
  };
}
