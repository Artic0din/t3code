import { AsyncResult } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { orchestrationEnvironment } from "../state/orchestration";
import { threadEnvironment } from "../state/threads";

// Settings lists archived threads; unarchiving one there shows its row from the same list.
threadEnvironment.readArchivedShellsFrom((environmentId, threadId) =>
  AsyncResult.getOrElse(
    appAtomRegistry.get(
      orchestrationEnvironment.archivedShellSnapshot({ environmentId, input: {} }),
    ),
    () => null,
  )?.threads.find(({ id }) => id === threadId),
);
