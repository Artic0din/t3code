/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { useState } from "react";

import { Input } from "../components/ui/input";
import { dismissReasonLabels, dismissReasons, type DismissReason } from "./decisionQueue";
import { RequestAction } from "./RequestAction";
import { requestActionsClass } from "./requestStyles";

export function DismissRequest({
  onDismiss,
}: {
  readonly onDismiss: (reason: DismissReason, note: string) => void;
}) {
  const [note, setNote] = useState("");
  return (
    <div role="group" aria-label="Dismiss" className="flex flex-col gap-2">
      <div className={requestActionsClass}>
        {dismissReasons.map((reason, index) => (
          <RequestAction
            key={reason}
            variant="outline"
            autoFocus={index === 0}
            onClick={() => onDismiss(reason, note)}
          >
            {dismissReasonLabels[reason]}
          </RequestAction>
        ))}
      </div>
      <Input
        aria-label="Optional note"
        placeholder="Optional note"
        size="sm"
        maxLength={1_024}
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
    </div>
  );
}
