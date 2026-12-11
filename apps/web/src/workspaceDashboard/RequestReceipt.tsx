/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { TurnItemId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon, CheckIcon } from "lucide-react";
import type { ReactNode } from "react";

import { ProjectFavicon } from "../components/ProjectFavicon";
import { useClientSettings } from "../hooks/useSettings";
import { useProject } from "../state/entities";
import { useV2ItemSupport } from "../state/v2ItemSupport";
import { buildThreadRouteParams } from "../threadRoutes";
import { formatShortTimestamp } from "../timestampFormat";
import { requestIdOf } from "./model";
import { useSendStatus, type RequestOutcome } from "./requestOutcomes";

/** The time of day `at`, as the user's settings show times. */
export function ClockTime({ at }: { readonly at: number }) {
  const format = useClientSettings((settings) => settings.timestampFormat);
  const iso = new Date(at).toISOString();
  return <time dateTime={iso}>{formatShortTimestamp(iso, format)}</time>;
}

/** Something the user did with a request, where the request was. */
export function RequestOutcomeCard({
  outcome,
  anchor,
  focused,
  children,
}: {
  readonly outcome: RequestOutcome;
  readonly anchor: string;
  readonly focused: boolean;
  readonly children: ReactNode;
}) {
  const project = useProject(outcome.project);
  return (
    <article
      id={anchor}
      tabIndex={-1}
      data-workspace-request-card=""
      ref={(node) => {
        if (!focused || !node) return;
        node.focus({ preventScroll: true });
        node.scrollIntoView({ block: "nearest" });
      }}
    >
      <header data-workspace-request-heading="">
        <span data-home-project-mark="">
          {project ? (
            <ProjectFavicon project={project} className="size-3.5 shrink-0" defer />
          ) : null}
        </span>
        <h3>{outcome.title}</h3>
      </header>
      <div data-workspace-request-body="">{children}</div>
    </article>
  );
}

type KeyedOutcome = Pick<RequestOutcome, "ref"> & { readonly key: string };

/** Whether T3 took the user's answer but couldn't get it to the agent, which its chat shows. */
export function useUndelivered({ ref, key }: KeyedOutcome) {
  const sourceItemId = TurnItemId.make(
    "turn-item:runtime-request-delivery-failure:" + requestIdOf(key),
  );
  const { environmentId, threadId } = ref;
  return useV2ItemSupport({ environmentId, sourceThreadId: threadId, sourceItemId }).item !== null;
}

/** Where an answered request was, until it clears. */
export function RequestReceipt({
  outcome,
  anchor,
  focused,
}: {
  readonly outcome: RequestOutcome & KeyedOutcome;
  readonly anchor: string;
  readonly focused: boolean;
}) {
  const undelivered = useUndelivered(outcome);
  const status = useSendStatus(outcome.key, outcome);
  const label = outcome.label ?? "";
  return (
    <RequestOutcomeCard outcome={outcome} anchor={anchor} focused={focused}>
      <div data-workspace-request-receipt="">
        {undelivered || status === "unconfirmed" ? (
          <p role="alert" className="text-destructive-foreground">
            {`Couldn’t confirm the agent got ${label || "your answer"}.`}
          </p>
        ) : status === "sent" ? (
          <p role="status">
            <CheckIcon aria-hidden />
            <span>{`Sent ${label}`.trim()}</span>
            <ClockTime at={outcome.at} />
          </p>
        ) : (
          <p role="status">Sending…</p>
        )}
        <Link to="/$environmentId/$threadId" params={buildThreadRouteParams(outcome.ref)}>
          View
          <ArrowUpRightIcon aria-hidden />
        </Link>
      </div>
    </RequestOutcomeCard>
  );
}
