import { useNowMinute } from "../hooks/useNowMinute";
import { requestKey, type Space } from "./model";

import { RequestCard } from "./RequestCard";

export type RequestNominee = Space["waiting"][number];

export function requestAnchor(request: RequestNominee) {
  return (
    "request-" +
    Array.from(requestKey(request), (character) => character.codePointAt(0)?.toString(16)).join("-")
  );
}

export function RequestQueue({
  requests,
  focusedRequest,
}: {
  readonly requests: readonly RequestNominee[];
  readonly focusedRequest?: string;
}) {
  const now = useNowMinute() + ":00.000Z";
  return (
    <ul data-workspace-request-queue="">
      {requests.map((request) => {
        const anchor = requestAnchor(request);
        return (
          <li key={anchor}>
            <RequestCard
              request={request}
              anchor={anchor}
              focused={focusedRequest === anchor}
              now={now}
            />
          </li>
        );
      })}
    </ul>
  );
}
