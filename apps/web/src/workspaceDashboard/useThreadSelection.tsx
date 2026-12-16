/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type ContextMenuSource,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useMessages } from "gt-react";
import type { MouseEvent } from "react";

import { deleteSelectedThreadEntries } from "../components/Sidebar.logic";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { useClientSettings } from "../hooks/useSettings";
import { useStableCallback } from "../hooks/useStableCallback";
import { useThreadActions } from "../hooks/useThreadActions";
import { isMacPlatform } from "../lib/utils";
import { readLocalApi } from "../localApi";
import { readThreadShell } from "../state/entities";
import { readEnvironmentScope } from "../state/session";
import { threadTriagePermitted } from "../state/use-orchestration-command";
import { useThreadSelectionStore } from "../threadSelectionStore";
import type { useThreadShortcuts } from "./useThreadShortcuts";

type Action = "settle" | "archive" | "delete";
type Result = AtomCommandResult<unknown, unknown> | null;

/** The sidebar's chats in order, each once, without those in a collapsed section. */
function keysOnScreen() {
  const rows = document.querySelectorAll<HTMLElement>(
    "[data-workspace-home-rail] [data-thread-item]",
  );
  const shown = [...rows].filter((row) => row.checkVisibility());
  return [...new Set(shown.map((row) => row.dataset.threadItem!))];
}

function selectedOnScreen() {
  const { selectedThreadKeys } = useThreadSelectionStore.getState();
  return keysOnScreen().filter((key) => selectedThreadKeys.has(key));
}

let isActing = false;
/** Another press while one action is being confirmed or carried out does nothing. */
async function oneAtATime(act: () => Promise<void>) {
  if (isActing) return;
  isActing = true;
  try {
    await act();
  } finally {
    isActing = false;
  }
}

/** Selecting several of the sidebar's chats and acting on them together. */
export function useThreadSelection(
  openKey: string | null,
  { settleQuietly }: ReturnType<typeof useThreadShortcuts>,
) {
  const m = useMessages();
  const { archiveThread, deleteThread } = useThreadActions();
  const confirmArchive = useClientSettings((settings) => settings.confirmThreadArchive);
  const confirmDelete = useClientSettings((settings) => settings.confirmThreadDelete);

  const clickRow = useStableCallback((event: MouseEvent, ref: ScopedThreadRef) => {
    const toggles = isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey;
    if (!toggles && !event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    const selection = useThreadSelectionStore.getState();
    const keys = keysOnScreen();
    const start = openKey !== null && keys.includes(openKey) ? openKey : null;
    if (toggles) selection.toggleThread(threadKey(ref), start);
    else selection.rangeSelectTo(threadKey(ref), keys, start);
  });

  async function archive(ref: ScopedThreadRef): Promise<Result> {
    let archived = false;
    const result = await archiveThread(ref, { onArchived: () => (archived = true) });
    return archived ? AsyncResult.success(undefined) : result;
  }

  async function run(action: Action, refs: readonly ScopedThreadRef[]) {
    const failed: { readonly key: string; readonly text: string }[] = [];
    async function act(ref: ScopedThreadRef, send: () => Promise<Result>) {
      const key = threadKey(ref);
      // Another machine may have archived or removed it since it was picked.
      if (!selectedOnScreen().includes(key)) return null;
      const title = readThreadShell(ref)?.title ?? "Thread";
      const result = await send();
      if (result?._tag === "Success") useThreadSelectionStore.getState().removeFromSelection([key]);
      else if (result && !isAtomCommandInterrupted(result)) {
        const reason = thrownErrorMessage(squashAtomCommandFailure(result), m);
        failed.push({ key, text: `${title}: ${reason ?? "An error occurred."}` });
      }
      return result;
    }
    if (action === "delete") {
      await deleteSelectedThreadEntries({
        entries: refs.map((ref) => ({ ref, threadKey: threadKey(ref) })),
        delete: ({ ref }, deletedThreadKeys) =>
          act(ref, () => deleteThread(ref, { deletedThreadKeys })),
      });
    } else {
      await Promise.all(
        refs.map((ref) =>
          act(ref, () => (action === "settle" ? settleQuietly(ref) : archive(ref))),
        ),
      );
    }
    if (failed.length === 0) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: `Failed to ${action} ${threads(failed.length)}`,
        description: failed.map(({ key, text }) => (
          <span key={key} className="block">
            {text}
          </span>
        )),
      }),
    );
  }

  const openMenu = useStableCallback(
    async (position: { readonly x: number; readonly y: number }, source: ContextMenuSource) => {
      const api = readLocalApi();
      if (!api) return;
      const selected = selectedOnScreen().map(parseThreadKey);
      const unsettled = selected.filter(
        (ref) => readThreadShell(ref)?.settledOverride !== "settled",
      );
      const canOperate = selected.every(({ environmentId }) =>
        readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
      );
      const clicked = await settlePromise(() =>
        api.contextMenu.show<Action>(
          [
            {
              id: "settle",
              label: `Settle (${unsettled.length})`,
              disabled:
                unsettled.length === 0 ||
                !unsettled.every(({ environmentId }) => threadTriagePermitted(environmentId)),
            },
            { id: "archive", label: `Archive (${selected.length})`, disabled: !canOperate },
            {
              id: "delete",
              label: `Delete (${selected.length})`,
              destructive: true,
              separatorBefore: true,
              disabled: !canOperate,
            },
          ],
          position,
          source,
        ),
      );
      if (clicked._tag === "Failure" || clicked.value === null) return;
      const action = clicked.value;
      await oneAtATime(async () => {
        if (action === "settle") return run(action, unsettled);
        const stillSelected = new Set(selectedOnScreen());
        const refs = selected.filter((ref) => stillSelected.has(threadKey(ref)));
        if (refs.length === 0) return;
        if (action === "archive" ? confirmArchive : confirmDelete) {
          const confirmed = await settlePromise(() =>
            action === "archive"
              ? api.dialogs.confirm(`Archive ${threads(refs.length)}?`)
              : api.dialogs.confirm(
                  `Delete ${threads(refs.length)}?\nThis permanently clears conversation history for these threads.`,
                  { variant: "destructive" },
                ),
          );
          if (confirmed._tag === "Failure" || !confirmed.value) return;
        }
        await run(action, refs);
      });
    },
  );

  return { clickRow, openMenu };
}

const threads = (count: number) => (count === 1 ? "1 thread" : `${count} threads`);
