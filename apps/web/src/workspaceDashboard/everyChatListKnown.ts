import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { allEnvironmentShellsBootstrappedAtom, environmentShell } from "../state/shell";

/** T3 counts a machine that cannot be reached as loaded, but its chats may still need the owner. */
export const everyChatListKnownAtom = Atom.make(
  (get) =>
    get(allEnvironmentShellsBootstrappedAtom) &&
    [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))].every(
      (environmentId) =>
        get(environmentShell.hasSnapshotAtom(environmentId)) &&
        get(environmentShell.statusAtom(environmentId)) === "live",
    ),
);
