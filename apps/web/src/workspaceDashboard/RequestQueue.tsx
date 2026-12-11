import { useNowMinute } from "../hooks/useNowMinute";
import { requestKey, type Space } from "./model";

import { RequestCard } from "./RequestCard";
import { RequestReceipt } from "./RequestReceipt";
import {
  inRequestOrder,
  isSending,
  useRequestOutcomes,
  type RequestOutcome,
} from "./requestOutcomes";

export type RequestNominee = Space["waiting"][number];

function keyAnchor(key: string) {
  return (
    "request-" + Array.from(key, (character) => character.codePointAt(0)?.toString(16)).join("-")
  );
}

export function requestAnchor(request: RequestNominee) {
  return keyAnchor(requestKey(request));
}

export function RequestQueue({
  requests,
  focusedRequest,
  showsReceipt = ({ project }) =>
    requests.some(
      (request) =>
        request.project.environmentId === project.environmentId &&
        request.project.id === project.projectId,
    ),
}: {
  readonly requests: readonly RequestNominee[];
  readonly focusedRequest?: string;
  /** Which answered requests to show. By default, those in the projects of `requests`. */
  readonly showsReceipt?: (outcome: RequestOutcome) => boolean;
}) {
  const now = useNowMinute() + ":00.000Z";
  const outcomes = useRequestOutcomes();
  const waiting = new Map(requests.map((request) => [requestKey(request), request]));
  const receipts = Object.entries(outcomes).flatMap(([key, outcome]) => {
    const { kind, status } = outcome;
    if (kind !== "approval" && kind !== "question") return [];
    // The thread can stop asking before the host's answer arrives.
    const answered =
      status === "sent" || (status === "sending" && isSending(key) && !waiting.has(key));
    return answered && (waiting.has(key) || showsReceipt(outcome)) ? [{ ...outcome, key }] : [];
  });
  const answered = new Set(receipts.map((receipt) => receipt.key));
  const rows = inRequestOrder([
    ...receipts,
    ...[...waiting].flatMap(([key, request]) =>
      answered.has(key) ? [] : [{ ...request, key, request }],
    ),
  ]);
  if (rows.length === 0) return null;
  return (
    <ul data-workspace-request-queue="">
      {rows.map((row) => {
        const anchor = keyAnchor(row.key);
        const focused = focusedRequest === anchor;
        return (
          <li key={anchor}>
            {"request" in row ? (
              <RequestCard request={row.request} anchor={anchor} focused={focused} now={now} />
            ) : (
              <RequestReceipt outcome={row} anchor={anchor} focused={focused} />
            )}
          </li>
        );
      })}
    </ul>
  );
}
