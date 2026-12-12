/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { composerFileLinksToPlainText } from "@t3tools/shared/composerInlineTokens";
import { Link } from "@tanstack/react-router";
import { EllipsisIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { JumpHintBadge } from "../components/sidebar/SidebarThreadRow";
import { useThreadIntentPrefetch } from "../components/sidebar/useThreadIntentPrefetch";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useComposerDraftStore, type DraftId } from "../composerDraftStore";
import { discardComposerDraft } from "../lib/discardComposerDraft";
import { buildDraftThreadRouteParams, buildThreadRouteParams } from "../threadRoutes";
import { InlineName } from "./InlineName";
import { useRenameThread, useThreadMenu } from "./ThreadMenu";

type RevealRow = (row: HTMLElement | null, key: string) => (() => void) | undefined;

/** One row of Recents: a chat, or a draft not sent yet. */
export type RecentRow = { readonly key: string; readonly title: string } & (
  | {
      readonly thread: EnvironmentThreadShell;
      readonly ref: ScopedThreadRef;
      readonly draftId: null;
    }
  | { readonly thread: null; readonly ref: null; readonly draftId: DraftId }
);

export const draftTitle = (prompt: string) =>
  composerFileLinksToPlainText(prompt).trim().split("\n", 1)[0] || "New chat";

export function SidebarRecents({
  rows,
  openKey,
  jumpLabels,
  revealRow,
}: {
  readonly rows: readonly RecentRow[];
  readonly openKey: string | null;
  readonly jumpLabels: ReadonlyMap<string, string>;
  readonly revealRow: RevealRow;
}) {
  return (
    <ul>
      {rows.map(({ key, thread, draftId }) =>
        thread ? (
          <RecentRow
            key={key}
            rowKey={key}
            thread={thread}
            isOpen={key === openKey}
            jumpLabel={jumpLabels.get(key)}
            revealRow={revealRow}
          />
        ) : (
          <DraftRow
            key={key}
            draftId={draftId}
            isOpen={key === openKey}
            jumpLabel={jumpLabels.get(key)}
          />
        ),
      )}
    </ul>
  );
}

function RecentRow({
  rowKey,
  thread,
  isOpen,
  jumpLabel,
  revealRow,
}: {
  readonly rowKey: string;
  readonly thread: EnvironmentThreadShell;
  readonly isOpen: boolean;
  readonly jumpLabel: string | undefined;
  readonly revealRow: RevealRow;
}) {
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const [renaming, setRenaming] = useState(false);
  const rename = useRenameThread();
  const { rowProps, openFrom } = useThreadMenu(ref, () => setRenaming(true));
  const prefetch = useThreadIntentPrefetch(ref);
  if (renaming) {
    return (
      <li data-home-recent="">
        <InlineName
          label="Thread title"
          initial={thread.title}
          onDone={(title) => {
            setRenaming(false);
            if (title && title !== thread.title) void rename(ref, title);
          }}
        />
      </li>
    );
  }
  return (
    <li
      data-home-recent=""
      data-open={isOpen || undefined}
      ref={isOpen ? (row) => revealRow(row, rowKey) : undefined}
    >
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(ref)}
        dir="auto"
        {...rowProps}
        {...prefetch}
      >
        {thread.title}
      </Link>
      <button type="button" aria-label={`Thread actions for ${thread.title}`} onClick={openFrom}>
        <EllipsisIcon />
      </button>
      {jumpLabel ? <JumpHintBadge label={jumpLabel} /> : null}
    </li>
  );
}

function DraftRow({
  draftId,
  isOpen,
  jumpLabel,
}: {
  readonly draftId: DraftId;
  readonly isOpen: boolean;
  readonly jumpLabel: string | undefined;
}) {
  const prompt = useComposerDraftStore((store) => store.draftsByThreadKey[draftId]?.prompt ?? "");
  const title = draftTitle(prompt);
  return (
    <li data-home-recent="" data-open={isOpen || undefined}>
      <Link
        to="/draft/$draftId"
        params={buildDraftThreadRouteParams(draftId)}
        dir="auto"
        aria-label={`${title}, unsent draft`}
      >
        {title}
      </Link>
      <button
        type="button"
        aria-label={`Discard draft ${title}`}
        onClick={() => discardComposerDraft(draftId)}
      >
        <XIcon />
      </button>
      {jumpLabel ? <JumpHintBadge label={jumpLabel} /> : null}
    </li>
  );
}
