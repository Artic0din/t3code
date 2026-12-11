import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { threadEnvironment } from "../state/threads";

export const pendingSidebarRemovalKeysAtom = Atom.make((get): ReadonlySet<string> => {
  const keys = new Set<string>();
  for (const environmentId of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
    for (const threadId of get(threadEnvironment.pendingRemovalIdsAtom(environmentId))) {
      keys.add(threadKey({ environmentId, threadId }));
    }
  }
  return keys;
});
