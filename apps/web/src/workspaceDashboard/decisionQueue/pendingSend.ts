import * as Schema from "effect/Schema";

import { readLocalStorageValue, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import { resolvedCutoffMs } from "./model";

const storageKey = "t3code:workspace-decision-sends:v1";
const sends = Schema.Record(
  Schema.String,
  Schema.Struct({ clientRequestId: Schema.String, text: Schema.String, at: Schema.Number }),
);
const none: typeof sends.Type = {};

/** A reply that left this device but isn't confirmed. Its ID lets a retry send it just once. */
export function readPendingSend(cardKey: string) {
  return readLocalStorageValue(storageKey, none, sends)[cardKey];
}

export function writePendingSend(
  cardKey: string,
  send: Omit<(typeof sends.Type)[string], "at"> | null,
) {
  writeLocalStorageValue(
    storageKey,
    ({ [cardKey]: _, ...others }) => ({
      ...Object.fromEntries(
        Object.entries(others).filter(([, { at }]) => at + resolvedCutoffMs > Date.now()),
      ),
      ...(send ? { [cardKey]: { ...send, at: Date.now() } } : {}),
    }),
    none,
    sends,
  );
}
