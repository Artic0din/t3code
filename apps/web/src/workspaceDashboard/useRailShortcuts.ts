import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useEffect } from "react";

import { isCommandPaletteOpen } from "../commandPaletteBus";
import { resolveAdjacentThreadId, threadShortcutContext } from "../components/Sidebar.logic";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  resolveShortcutCommand,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
} from "../keybindings";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { blockConfirmationShortcut, isInsideKeybindingCapture } from "../shortcuts/dispatcher";
import { primaryServerKeybindingsAtom } from "../state/server";
import { buildThreadRouteParams, resolveThreadRouteRef } from "../threadRoutes";

/** The thread sidebar's next, previous and jump keys, over the chats the Home rail lists. */
export function useRailShortcuts(refs: readonly ScopedThreadRef[]) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const navigate = useNavigate();
  const current = resolveThreadRouteRef(useParams({ strict: false }));
  const onKeyDown = useStableCallback((event: KeyboardEvent, capture: boolean) => {
    if (event.defaultPrevented || event.repeat || isCommandPaletteOpen() || isModelPickerOpen()) {
      return;
    }
    if (isInsideKeybindingCapture(event.target)) return;
    const command = resolveShortcutCommand(event, keybindings, {
      platform: navigator.platform,
      matchCommand: (candidate) =>
        capture
          ? threadTraversalDirectionFromCommand(candidate) !== null
          : threadJumpIndexFromCommand(candidate) !== null,
      readContext: () => threadShortcutContext(current),
    });
    // Traversal runs before a focused editor can consume the key. Jumps wait for the bubble phase.
    const direction = capture ? threadTraversalDirectionFromCommand(command) : null;
    const jumpIndex = capture ? null : threadJumpIndexFromCommand(command ?? "");
    if (direction === null && jumpIndex === null) return;
    if (blockConfirmationShortcut(event)) return;
    const keys = refs.map(threadKey);
    const currentKey = current && threadKey(current);
    const target =
      direction === null
        ? keys[jumpIndex ?? 0]
        : resolveAdjacentThreadId({
            threadIds: keys,
            currentThreadId: currentKey !== null && keys.includes(currentKey) ? currentKey : null,
            direction,
          });
    const ref = refs.find((candidate) => threadKey(candidate) === target);
    if (!ref) return;
    event.preventDefault();
    event.stopPropagation();
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keydown for thread navigation shortcuts
  useEffect(() => {
    const onCapture = (event: KeyboardEvent) => onKeyDown(event, true);
    const onBubble = (event: KeyboardEvent) => onKeyDown(event, false);
    window.addEventListener("keydown", onCapture, true);
    window.addEventListener("keydown", onBubble);
    return () => {
      window.removeEventListener("keydown", onCapture, true);
      window.removeEventListener("keydown", onBubble);
    };
  }, [onKeyDown]);
}
