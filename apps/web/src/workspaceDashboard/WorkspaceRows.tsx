/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import type { Space } from "./model";
import type { ReactNode } from "react";
import { useSpaceMenu, type SpaceMoves } from "./useSpaceMenu";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { LayoutGridIcon } from "lucide-react";
import { ProjectFavicon } from "../components/ProjectFavicon";
import { CompactTime } from "./CompactTime";
import { EnvironmentMachineIcon } from "../components/EnvironmentMachineIcon";
import { useEnvironment } from "../state/environments";
import { buildThreadRouteParams } from "../threadRoutes";

export function SpaceMark({ project }: { readonly project: Space["project"] }) {
  return <ProjectFavicon project={project} className="size-3.5 shrink-0" defer />;
}

export function CompactSpaceLink({
  space,
  showActivity = false,
  needsAttention: attention,
  onNewGroup,
  moves,
}: {
  readonly space: Space;
  readonly showActivity?: boolean;
  readonly needsAttention?: boolean;
  readonly onNewGroup?: () => void;
  readonly moves?: SpaceMoves | undefined;
}) {
  const needsAttention = attention ?? space.waiting.length > 0;
  const machine = useEnvironment(space.latestMachine);
  const { menuProps } = useSpaceMenu(space, onNewGroup, moves);
  const details = (
    <>
      <SpaceMark project={space.project} />
      <span>{space.project.title}</span>
      {showActivity ? (
        <small>
          {space.workingCount > 0 ? (
            <>
              {`${space.workingCount} running`}
              {" ·"}
            </>
          ) : null}
          <MachineMark machine={machine} />
          <time dateTime={space.updatedAt}>
            <CompactTime timestamp={space.updatedAt} />
          </time>
        </small>
      ) : null}
    </>
  );
  if (showActivity || !space.lead) {
    return (
      <Link
        data-home-space-row=""
        to="/spaces/$environmentId/$projectId"
        params={space.ref}
        {...menuProps}
      >
        {details}
        {!showActivity && needsAttention ? (
          <i data-home-attention-dot="" role="img" aria-label="Needs me" />
        ) : null}
      </Link>
    );
  }
  return (
    <div data-home-rail-space="" {...menuProps}>
      <Link
        data-home-space-row=""
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(space.lead.ref)}
      >
        {details}
      </Link>
      {needsAttention ? <i data-home-attention-dot="" role="img" aria-label="Needs me" /> : null}
      <Link
        data-home-rail-space-overview=""
        to="/spaces/$environmentId/$projectId"
        params={space.ref}
        aria-label={`Open ${space.project.title} overview`}
      >
        <LayoutGridIcon />
      </Link>
    </div>
  );
}

export function SectionHeading({
  count,
  children,
}: {
  readonly count?: number;
  readonly children: ReactNode;
}) {
  return (
    <h2 data-space-section="">
      {children}
      {count ? <small>{count}</small> : null}
    </h2>
  );
}

export function MachineMark({ machine }: { readonly machine: ReturnType<typeof useEnvironment> }) {
  return machine ? (
    <EnvironmentMachineIcon
      kind={resolveEnvironmentMachineKind(machine.serverConfig)}
      role="img"
      aria-label={machine.label}
    />
  ) : null;
}
