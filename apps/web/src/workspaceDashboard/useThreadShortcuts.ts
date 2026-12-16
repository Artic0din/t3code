/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { THREAD_JUMP_KEYBINDING_COMMANDS, type ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { useEffect, useRef } from "react";

import { registerAdvanceToNextThread } from "../advanceToNextThread";
import { isCommandPaletteOpen } from "../commandPaletteBus";
import {
  resolveAdjacentThreadId,
  shouldNavigateAfterThreadPark,
  threadShortcutContext,
} from "../components/Sidebar.logic";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { useSidebarMobile } from "../components/ui/sidebar";
import type { DraftId } from "../composerDraftStore";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useStableCallback } from "../hooks/useStableCallback";
import { useThreadActions } from "../hooks/useThreadActions";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { registerSettleAndAdvance, registerSnoozeAndAdvance } from "../settleAndAdvance";
import { registerCommands } from "../shortcuts/dispatcher";
import { readThreadShell } from "../state/entities";
import { buildDraftThreadRouteParams, buildThreadRouteParams } from "../threadRoutes";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { isOpen } from "./model";
import type { useOpenThread } from "./useOpenThread";

export type SidebarRow = { readonly key: string } & (
  | { readonly ref: ScopedThreadRef }
  | { readonly draftId: DraftId }
);

function readOpenWork(ref: ScopedThreadRef) {
  const thread = readThreadShell(ref);
  return thread !== null && isOpen(thread, { now: new Date().toISOString() });
}

/**
 * T3's thread shortcuts over the dashboard's list: next and previous over every row, the number
 * jumps over `jumpRows`, and moving on once a chat is settled, snoozed or sent.
 */
export function useThreadShortcuts(
  rows: readonly SidebarRow[],
  jumpRows: readonly SidebarRow[],
  open: ReturnType<typeof useOpenThread>,
) {
  const m = useMessages();
  const navigate = useNavigate();
  const newThread = useNewThreadHandler();
  const { settleThread, snoozeThread } = useThreadActions();
  const { setOpenMobile } = useSidebarMobile();
  const parking = useRef(new Set<string>());

  function go(row: SidebarRow | undefined) {
    if (!row) return false;
    setOpenMobile(false);
    if ("ref" in row) {
      void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(row.ref) });
    } else {
      void navigate({ to: "/draft/$draftId", params: buildDraftThreadRouteParams(row.draftId) });
    }
    return true;
  }
  function move(row: SidebarRow | undefined) {
    const moved = go(row);
    if (moved) useThreadSelectionStore.getState().clearSelection();
    return moved;
  }
  const step = useStableCallback((direction: "previous" | "next") => {
    const key = resolveAdjacentThreadId({
      threadIds: rows.map((row) => row.key),
      currentThreadId: open.rowKey,
      direction,
    });
    return move(rows.find((row) => row.key === key));
  });
  const jump = useStableCallback((index: number) => move(jumpRows[index]));
  const readContext = useStableCallback(() => threadShortcutContext(open.ref));
  const readOpenKey = useStableCallback(() => open.ref && threadKey(open.ref));

  // Planned before the chat leaves its place in the list.
  const planNext = useStableCallback((ref: ScopedThreadRef, wrap: boolean) => {
    if (readOpenKey() !== threadKey(ref)) return null;
    const at = rows.findIndex((row) => row.key === open.rowKey);
    const following = at === -1 ? [] : [...rows.slice(at + 1), ...(wrap ? rows.slice(0, at) : [])];
    const thread = readThreadShell(ref);
    return () => {
      if (go(following.find((row) => "ref" in row && readOpenWork(row.ref)))) return;
      if (thread) void newThread(scopeProjectRef(thread.environmentId, thread.projectId));
      else void navigate({ to: "/" });
    };
  });
  const park = useStableCallback(
    async (
      ref: ScopedThreadRef,
      action: "settle" | "snooze",
      run: () => Promise<AtomCommandResult<unknown, unknown>>,
    ) => {
      const key = threadKey(ref);
      if (parking.current.has(key)) return null;
      parking.current.add(key);
      const advance = planNext(ref, true);
      const result = await run();
      parking.current.delete(key);
      if (result._tag === "Failure") return result;
      const now = new Date().toISOString();
      const thread = readThreadShell(ref);
      const currentThreadKey = readOpenKey();
      if (shouldNavigateAfterThreadPark({ threadKey: key, currentThreadKey, action, now, thread }))
        advance?.();
      return result;
    },
  );
  async function report(action: "settle" | "snooze", parked: ReturnType<typeof park>) {
    const result = await parked;
    if (result?._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: `Failed to ${action} thread`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "An error occurred.",
      }),
    );
  }
  const settleQuietly = (ref: ScopedThreadRef) => park(ref, "settle", () => settleThread(ref));
  const settle = useStableCallback(
    (ref: ScopedThreadRef) => void report("settle", settleQuietly(ref)),
  );
  const snooze = useStableCallback(
    (ref: ScopedThreadRef, { snoozedUntil }: { readonly snoozedUntil: string }) =>
      void report(
        "snooze",
        park(ref, "snooze", () => snoozeThread(ref, snoozedUntil)),
      ),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the dashboard's list with T3's window shortcuts and its module-level settle, snooze and advance registries
  useEffect(() => {
    const consume = (event: KeyboardEvent, moved: boolean) => {
      if (!moved) return false;
      event.preventDefault();
      event.stopPropagation();
      return true;
    };
    const when = (event: KeyboardEvent) =>
      !event.repeat && !isCommandPaletteOpen() && !isModelPickerOpen();
    const disposers = [
      registerCommands(
        {
          "thread.previous": (event) => consume(event, step("previous")),
          "thread.next": (event) => consume(event, step("next")),
        },
        // A focused editor would otherwise take the keys.
        { capture: true, when, context: readContext },
      ),
      registerCommands(
        Object.fromEntries(
          THREAD_JUMP_KEYBINDING_COMMANDS.map((command, index) => [
            command,
            (event: KeyboardEvent) => consume(event, jump(index)),
          ]),
        ),
        { when, context: readContext },
      ),
      registerSettleAndAdvance(settle),
      registerSnoozeAndAdvance(snooze),
      // Sending and moving on stops at the end of the list.
      registerAdvanceToNextThread((ref) => planNext(ref, false) ?? (() => {})),
    ];
    return () => {
      for (const dispose of disposers) dispose();
    };
  }, [jump, planNext, readContext, settle, snooze, step]);

  return { settleQuietly };
}
