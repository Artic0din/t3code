/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { CalendarDaysIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import type { SpaceResourceState } from "./model";

export function SpaceMeetings({ resources }: { readonly resources: SpaceResourceState }) {
  if (resources.status === "loading")
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading meetings…
      </p>
    );
  const issue = resources.status === "ready" ? resources.trouble : resources.status;
  const status =
    issue === "offline"
      ? "The meeting feed is offline."
      : issue === "unavailable"
        ? "Meetings are unavailable."
        : issue === "partial"
          ? "Some meetings are unavailable."
          : null;
  if (
    resources.status === "disconnected" ||
    (resources.status === "ready" && !status && resources.data.notConnected?.includes("meetings"))
  )
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Not connected
      </p>
    );
  const meetings = resources.status === "ready" ? resources.data.meetings : [];
  const notice = status ? (
    <div>
      <p role="status">{status}</p>
      {resources.retry ? (
        <Button variant="ghost" size="sm" onClick={resources.retry}>
          Retry meetings
        </Button>
      ) : null}
    </div>
  ) : null;
  if (meetings.length === 0) {
    if (notice) return notice;
    return <p className="text-sm text-muted-foreground">No meetings yet.</p>;
  }
  return (
    <section>
      {notice}
      <h2 className="mb-2 flex items-baseline gap-2 text-sm font-semibold">
        Meetings{" "}
        <span className="text-xs font-normal tabular-nums text-muted-foreground">
          {meetings.length}
        </span>
      </h2>
      <ul className="space-y-3">
        {meetings.map((meeting) => (
          <li key={meeting.id} className="rounded-xl border border-border bg-card px-4 py-3">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h3 className="flex min-w-0 items-center gap-2 text-sm font-medium wrap-anywhere">
                <CalendarDaysIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                {meeting.title}
              </h3>
              <time dateTime={meeting.heldAt} className="text-xs text-muted-foreground">
                {formatRelativeTimeLabel(meeting.heldAt)}
              </time>
            </div>
            <p className="mt-2 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
              {meeting.recap}
            </p>
            {meeting.decisions.length > 0 ? (
              <div className="mt-3 border-t border-border pt-3">
                <h4 className="text-xs font-medium">Decisions</h4>
                <ul className="mt-1 list-disc space-y-1 ps-5 text-sm text-muted-foreground">
                  {[...new Set(meeting.decisions)].map((decision) => (
                    <li key={decision} className="wrap-anywhere">
                      {decision}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
