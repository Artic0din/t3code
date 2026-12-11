import { T, useMessages } from "gt-react";
import { ArrowRightIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import type { SpaceResourceState } from "./model";

export function SpaceCatchUp({
  resources,
  onOpenLead,
}: {
  readonly resources: SpaceResourceState;
  readonly onOpenLead?: (() => void) | undefined;
}) {
  const messages = useMessages();
  const catchUp = resources.status === "ready" ? resources.data.catchUp : undefined;
  if (!catchUp) return null;
  const age = formatRelativeTimeLabel(catchUp.updatedAt, undefined, messages);
  return (
    <section className="rounded-xl border border-border bg-muted/40 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <h2 className="flex items-baseline gap-2 text-sm font-medium">
          <T>Catch-up</T>{" "}
          {age ? (
            <time
              dateTime={catchUp.updatedAt}
              className="text-xs font-normal text-muted-foreground"
            >
              {age}
            </time>
          ) : null}
        </h2>
        {onOpenLead ? (
          <Button type="button" variant="ghost-muted" size="sm" onClick={onOpenLead}>
            <T>Open lead chat</T>
            <ArrowRightIcon aria-hidden />
          </Button>
        ) : null}
      </div>
      <p className="mt-1 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
        {catchUp.text}
      </p>
    </section>
  );
}
