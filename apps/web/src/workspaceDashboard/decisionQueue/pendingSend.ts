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
  scope: Schema.optionalKey(
    Schema.Struct({
      environmentId: Schema.String,
      projectId: Schema.String,
      threadId: Schema.String,
    }),
  ),
  /** The chat, and the version of its decision, the reply was written for. */
  revision: Schema.optionalKey(Schema.String),
  /** The host turned this ID down, so the reply needs a new one. */
  refused: Schema.optionalKey(Schema.Boolean),
  refusedId: Schema.optionalKey(Schema.String),
});
export type PendingSend = typeof pendingSend.Type;
const sends = Schema.Record(Schema.String, pendingSend);
const none: typeof sends.Type = {};

/** Every reply the user sent that hasn't arrived for sure, by its card's key. */
export function usePendingSends() {
  return useLocalStorage(storageKey, none, sends)[0];
}

export function writePendingSend(cardKey: string, send: Omit<PendingSend, "at"> | null) {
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
  reply: Pick<PendingSend, "text" | "scope"> & { readonly revision: string },
  seen: string | undefined,
): Omit<PendingSend, "at"> {
  const read = () => readLocalStorageValue(storageKey, none, sends)[cardKey];
  const saved = read();
  const same = saved?.text === reply.text && saved.revision === reply.revision;
  if (saved && !same && saved.clientRequestId !== seen) {
    throw new Error("Another window has an unsent reply to this decision. Check that one first.");
  }
  const clientRequestId = same && !saved.refused ? saved.clientRequestId : randomUUID();
  const refusedId =
    saved?.revision === reply.revision
      ? saved.refused
        ? saved.clientRequestId
        : saved.refusedId
      : undefined;
  const send = { ...reply, clientRequestId, ...(refusedId ? { refusedId } : {}) };
  writePendingSend(cardKey, send);
  if (read()?.clientRequestId !== clientRequestId) {
    throw new Error("Couldn’t save the reply on this device, so it wasn’t sent.");
  }
  return send;
}
