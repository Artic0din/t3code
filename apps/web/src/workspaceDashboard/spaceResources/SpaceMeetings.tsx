import { T, useMessages } from "gt-react";
import { CalendarDaysIcon } from "lucide-react";

import { formatRelativeTimeLabel } from "~/timestampFormat";

import type { SpaceResourceState } from "./model";

export function SpaceMeetings({ resources }: { readonly resources: SpaceResourceState }) {
  const messages = useMessages();
  if (resources.status === "loading")
    return (
      <p role="status" className="text-sm text-muted-foreground">
        <T>Loading meetings…</T>
      </p>
    );
  if (resources.status === "unavailable")
    return (
      <p role="status" className="text-sm text-muted-foreground">
        <T>Meetings are unavailable.</T>
      </p>
    );
  if (resources.data.meetings.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>No meetings yet.</T>
      </p>
    );
  }
  return (
    <section>
      <h2 className="mb-2 flex items-baseline gap-2 text-sm font-semibold">
        <T>Meetings</T>{" "}
        <span className="text-xs font-normal tabular-nums text-muted-foreground">
          {resources.data.meetings.length}
        </span>
      </h2>
      <ul className="space-y-3">
        {resources.data.meetings.map((meeting) => (
          <li key={meeting.id} className="rounded-xl border border-border bg-card px-4 py-3">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h3 className="flex min-w-0 items-center gap-2 text-sm font-medium wrap-anywhere">
                <CalendarDaysIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                {meeting.title}
              </h3>
              <time dateTime={meeting.heldAt} className="text-xs text-muted-foreground">
                {formatRelativeTimeLabel(meeting.heldAt, undefined, messages)}
              </time>
            </div>
            <p className="mt-2 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
              {meeting.recap}
            </p>
            {meeting.decisions.length > 0 ? (
              <div className="mt-3 border-t border-border pt-3">
                <h4 className="text-xs font-medium">
                  <T>Decisions</T>
                </h4>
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
