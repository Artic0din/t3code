/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import type { useDecisionQueue } from "./useDecisionQueue";

/** Says when decisions may be out of date, or answers haven't reached the feed. */
export function DecisionFeedTrouble({
  outOfDate,
  unsaved,
  retry,
}: ReturnType<typeof useDecisionQueue>["trouble"]) {
  if (!outOfDate && unsaved === 0) return null;
  return (
    <p role="status" data-decision-feed-trouble="">
      {outOfDate && <span>Decisions may be out of date.</span>}
      {unsaved > 0 && (
        <span>
          {unsaved === 1 ? "1 answer wasn’t saved." : `${unsaved} answers weren’t saved.`}
        </span>
      )}
      <button type="button" onClick={retry}>
        Try again
      </button>
    </p>
  );
}
