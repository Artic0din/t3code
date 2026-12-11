/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { composerFileLinksToPlainText } from "@t3tools/shared/composerInlineTokens";
import { Link } from "@tanstack/react-router";
import { EllipsisIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { JumpHintBadge } from "../components/sidebar/SidebarThreadRow";
import { useThreadIntentPrefetch } from "../components/sidebar/useThreadIntentPrefetch";
import { useComposerDraftStore, type DraftId } from "../composerDraftStore";
import { discardComposerDraft } from "../lib/discardComposerDraft";
import { buildDraftThreadRouteParams, buildThreadRouteParams } from "../threadRoutes";
import { InlineName } from "./InlineName";
import { useRenameThread, useThreadMenu } from "./ThreadMenu";
import { draftRowKey } from "./useOpenThread";

type RevealRow = (row: HTMLElement | null, key: string) => (() => void) | undefined;

export function SidebarRecents({
  threads,
  draftIds,
  openKey,
  jumpLabels,
  revealRow,
}: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly draftIds: readonly DraftId[];
  readonly openKey: string | null;
  readonly jumpLabels: ReadonlyMap<string, string>;
  readonly revealRow: RevealRow;
}) {
  return (
    <ul>
      {draftIds.map((draftId) => (
        <DraftRow
          key={draftId}
          draftId={draftId}
          isOpen={draftRowKey(draftId) === openKey}
          jumpLabel={jumpLabels.get(draftRowKey(draftId))}
        />
      ))}
      {threads.map((thread) => {
        const key = threadKey(scopeThreadRef(thread.environmentId, thread.id));
        return (
          <RecentRow
            key={key}
            rowKey={key}
            thread={thread}
            isOpen={key === openKey}
            jumpLabel={jumpLabels.get(key)}
            revealRow={revealRow}
          />
        );
      })}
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
  const { menuProps, openFrom } = useThreadMenu(ref, () => setRenaming(true));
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
        {...menuProps}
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
  const title = composerFileLinksToPlainText(prompt).trim().split("\n", 1)[0] || "New chat";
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
