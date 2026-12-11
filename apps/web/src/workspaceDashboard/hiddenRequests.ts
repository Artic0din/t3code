import * as Schema from "effect/Schema";

import { useLocalStorage } from "../hooks/useLocalStorage";
import { useNowMinute } from "../hooks/useNowMinute";

const hiddenRequests = Schema.Record(Schema.String, Schema.Number);
const none: typeof hiddenRequests.Type = {};
// shortcut: a dismissal lasts 30 days so stored entries expire, extend it if requests wait longer.
const DISMISSED_MS = 30 * 86_400_000;

/** Requests the user dismissed or snoozed on this device. The agent still waits in its thread. */
export function useHiddenRequests() {
  const now = Date.parse(useNowMinute() + ":00.000Z");
  const [stored, setStored] = useLocalStorage(
    "t3code:workspace-hidden-requests:v1",
    none,
    hiddenRequests,
  );
  return {
    isHidden: (key: string) => (stored[key] ?? 0) > now,
    showAll: () => setStored(none),
    hide: (key: string, until?: number) =>
      setStored((current) => {
        const end = until ?? Date.now() + DISMISSED_MS;
        return Object.fromEntries(
          Object.entries({ ...current, [key]: end }).filter(([, expiry]) => expiry > Date.now()),
        );
      }),
  };
}
