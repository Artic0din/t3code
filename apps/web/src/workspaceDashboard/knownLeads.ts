import { threadKey } from "@t3tools/client-runtime/state/entities";
import * as Schema from "effect/Schema";
import { useEffect } from "react";

import { useLocalStorage, writeLocalStorageValue } from "../hooks/useLocalStorage";
import type { Space } from "./model";

const storageKey = "t3-workspace-space-leads-v1";
const schema = Schema.Array(Schema.String);
const none: typeof schema.Type = [];

/** Chats that have led a Space on this device, whatever their title or pin is now. */
export function useKnownLeads(): ReadonlySet<string> {
  return new Set(useLocalStorage(storageKey, none, schema)[0]);
}

export function useRememberLeads(spaces: readonly Space[], known: ReadonlySet<string>) {
  const leads = spaces.flatMap(({ lead }) => (lead ? [threadKey(lead.ref)] : []));
  const added = JSON.stringify(leads.filter((lead) => !known.has(lead)));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records each Space's lead on this device, so it is still known once another replaces it
  useEffect(() => {
    const keys = JSON.parse(added) as string[];
    if (keys.length === 0) return;
    writeLocalStorageValue(
      storageKey,
      (current) => [...new Set([...current, ...keys])],
      none,
      schema,
    );
  }, [added]);
}
