/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { threadKey } from "@t3tools/client-runtime/state/entities";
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
import type { MouseEvent } from "react";

import { deleteSelectedThreadEntries } from "../components/Sidebar.logic";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { useClientSettings } from "../hooks/useSettings";
import { useStableCallback } from "../hooks/useStableCallback";
import { useThreadActions } from "../hooks/useThreadActions";
import { m } from "../i18n/messages";
import { isMacPlatform } from "../lib/utils";
import { readLocalApi } from "../localApi";
import { readThreadShell } from "../state/entities";
import { readEnvironmentScope } from "../state/session";
import { threadTriagePermitted } from "../state/use-orchestration-command";
import { useThreadSelectionStore } from "../threadSelectionStore";
import type { useThreadShortcuts } from "./useThreadShortcuts";

type Action = "settle" | "archive" | "delete";
type Result = AtomCommandResult<unknown, unknown> | null;

/** Selecting several of the sidebar's chats, listed here in order, and acting on them together. */
export function useThreadSelection(
  chats: ReadonlyMap<string, ScopedThreadRef>,
  openKey: string | null,
  { settleQuietly }: ReturnType<typeof useThreadShortcuts>,
) {
  const { archiveThread, deleteThread } = useThreadActions();
  const confirmArchive = useClientSettings((settings) => settings.confirmThreadArchive);
  const confirmDelete = useClientSettings((settings) => settings.confirmThreadDelete);

  const clickRow = useStableCallback((event: MouseEvent, ref: ScopedThreadRef) => {
    const toggles = isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey;
    if (!toggles && !event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    const selection = useThreadSelectionStore.getState();
    const start = openKey !== null && chats.has(openKey) ? openKey : null;
    if (toggles) selection.toggleThread(threadKey(ref), start);
    else selection.rangeSelectTo(threadKey(ref), [...chats.keys()], start);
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
      const { selectedThreadKeys } = useThreadSelectionStore.getState();
      const selected = [...chats].flatMap(([key, ref]) =>
        selectedThreadKeys.has(key) ? [ref] : [],
      );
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
      if (action === "settle") return run(action, unsettled);
      if (action === "archive" ? confirmArchive : confirmDelete) {
        const confirmed = await settlePromise(() =>
          action === "archive"
            ? api.dialogs.confirm(`Archive ${threads(selected.length)}?`)
            : api.dialogs.confirm(
                `Delete ${threads(selected.length)}?\nThis permanently clears conversation history for these threads.`,
                { variant: "destructive" },
              ),
        );
        if (confirmed._tag === "Failure" || !confirmed.value) return;
      }
      await run(action, selected);
    },
  );

  return { clickRow, openMenu };
}

const threads = (count: number) => (count === 1 ? "1 thread" : `${count} threads`);
