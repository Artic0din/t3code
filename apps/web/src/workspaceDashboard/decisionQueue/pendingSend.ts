import * as Schema from "effect/Schema";

import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";
import { randomUUID } from "../../lib/utils";

const storageKey = "t3code:workspace-decision-sends:v1";
const pendingSend = Schema.Struct({
  clientRequestId: Schema.String,
  text: Schema.String,
  at: Schema.Number,
  /** The chat, and the version of its decision, the reply was written for. */
  revision: Schema.optionalKey(Schema.String),
  /** The host turned this ID down, so the reply needs a new one. */
  refused: Schema.optionalKey(Schema.Boolean),
});
const sends = Schema.Record(Schema.String, pendingSend);
const none: typeof sends.Type = {};

/** Every reply the user sent that hasn't arrived for sure, by its card's key. */
export function usePendingSends() {
  return useLocalStorage(storageKey, none, sends)[0];
}

export function writePendingSend(
  cardKey: string,
  send: Omit<typeof pendingSend.Type, "at"> | null,
) {
  writeLocalStorageValue(
    storageKey,
    ({ [cardKey]: _, ...others }) =>
      send ? { ...others, [cardKey]: { ...send, at: Date.now() } } : others,
    none,
    sends,
  );
}

/**
 * Saves a reply before it is sent, under the ID it already has or a new one. `seen` is the ID of
 * the unsent reply the user was shown, because replacing any other would lose it.
 */
export function claimSend(
  cardKey: string,
  { text, revision, seen }: { text: string; revision: string; seen: string | undefined },
): string {
  const read = () => readLocalStorageValue(storageKey, none, sends)[cardKey];
  const saved = read();
  const same = saved?.text === text && saved.revision === revision;
  if (saved && !same && saved.clientRequestId !== seen) {
    throw new Error("Another window has an unsent reply to this decision. Check that one first.");
  }
  const clientRequestId = same && !saved.refused ? saved.clientRequestId : randomUUID();
  writePendingSend(cardKey, { clientRequestId, text, revision });
  if (read()?.clientRequestId !== clientRequestId) {
    throw new Error("Couldn’t save the reply on this device, so it wasn’t sent.");
  }
  return clientRequestId;
}
