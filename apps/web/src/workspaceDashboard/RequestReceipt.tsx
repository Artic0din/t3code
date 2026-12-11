/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon, CheckIcon } from "lucide-react";

import { ProjectFavicon } from "../components/ProjectFavicon";
import { useClientSettings } from "../hooks/useSettings";
import { useProject } from "../state/entities";
import { buildThreadRouteParams } from "../threadRoutes";
import { formatShortTimestamp } from "../timestampFormat";
import type { RequestOutcome } from "./requestOutcomes";

/** The time of day `at`, as the user's settings show times. */
export function ClockTime({ at }: { readonly at: number }) {
  const format = useClientSettings((settings) => settings.timestampFormat);
  const iso = new Date(at).toISOString();
  return <time dateTime={iso}>{formatShortTimestamp(iso, format)}</time>;
}

/** Where an answered request was, until it clears. */
export function RequestReceipt({
  outcome,
  anchor,
  focused,
}: {
  readonly outcome: RequestOutcome;
  readonly anchor: string;
  readonly focused: boolean;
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
      <div data-workspace-request-body="">
        <div data-workspace-request-receipt="">
          {outcome.status === "sent" ? (
            <p role="status">
              <CheckIcon aria-hidden />
              <span>{`Sent ${outcome.label ?? ""}`.trim()}</span>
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
      </div>
    </article>
  );
}
