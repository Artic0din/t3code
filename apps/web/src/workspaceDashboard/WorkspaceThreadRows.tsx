import { threadKey } from "@t3tools/client-runtime/state/entities";
import * as DateTime from "effect/DateTime";
import { T } from "gt-react";
import { Link } from "@tanstack/react-router";

import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";

import { useEnvironment } from "../state/environments";
import { buildThreadRouteParams } from "../threadRoutes";
import { CompactTime } from "./CompactTime";
import { MachineMark } from "./WorkspaceRows";
import type { WorkspaceThread } from "./model";

export function latestMessage({ thread }: WorkspaceThread) {
  const message = thread.source.latestVisibleMessage;
  const text = message?.text
    .trim()
    .split("\n", 1)[0]
    ?.replace(/^(?:#{1,6}|>|[-*])\s+/, "")
    .replace(/\*\*|`/g, "");
  return message && text
    ? { text, role: message.role, updatedAt: DateTime.formatIso(message.updatedAt) }
    : undefined;
}

export function ThreadRows({
  rows,
  lead = null,
  showProject = false,
}: {
  readonly rows: readonly WorkspaceThread[];
  readonly lead?: WorkspaceThread | null | undefined;
  readonly showProject?: boolean;
}) {
  return (
    <ul data-space-rows="">
      {rows.map((row) => (
        <ThreadRow
          key={threadKey(row.ref)}
          row={row}
          isLead={row === lead}
          showProject={showProject}
        />
      ))}
    </ul>
  );
}

function ThreadRow({
  row,
  isLead,
  showProject,
}: {
  readonly row: WorkspaceThread;
  readonly isLead: boolean;
  readonly showProject: boolean;
}) {
  const { ref, thread, project } = row;
  const machine = useEnvironment(ref.environmentId);
  const detail = showProject ? project.title : latestMessage(row)?.text;
  return (
    <li>
      <Link to="/$environmentId/$threadId" params={buildThreadRouteParams(ref)}>
        <i data-space-row-dot={isThreadWorking(thread) ? "working" : ""} aria-hidden />
        <span>
          <strong>
            {thread.title}
            {isLead ? (
              <small data-space-badge="">
                <T>Lead</T>
              </small>
            ) : null}
          </strong>
          {detail ? <small>{detail}</small> : null}
        </span>
        <small>
          <MachineMark machine={machine} />
          <time dateTime={thread.updatedAt}>
            <CompactTime timestamp={thread.updatedAt} />
          </time>
        </small>
      </Link>
    </li>
  );
}
