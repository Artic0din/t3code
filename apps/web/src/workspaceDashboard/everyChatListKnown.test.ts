import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionTarget,
  PrimaryConnectionTarget,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import type { EnvironmentId } from "@t3tools/contracts";
import { EMPTY_SHELL_STATE, type EnvironmentShellState } from "@t3tools/client-runtime/state/shell";
import * as Option from "effect/Option";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";

import { environmentCatalog } from "../connection/catalog";
import { environmentShell } from "../state/shell";
import { everyChatListKnownAtom } from "./everyChatListKnown";
import { local, remote } from "./fixtures.test-support";

const target = (environmentId: EnvironmentId) =>
  environmentId === local
    ? new PrimaryConnectionTarget({
        environmentId,
        label: environmentId,
        httpBaseUrl: "https://local.example.test",
        wsBaseUrl: "wss://local.example.test",
      })
    : new BearerConnectionTarget({ environmentId, connectionId: environmentId, label: "Away" });
const list = {
  schemaVersion: 1 as const,
  snapshotSequence: 1,
  projects: [],
  threads: [],
  archivedThreads: [],
};

/** Two machines, of which the second is offline. */
function known(has: readonly EnvironmentId[], isReady = true, online = false) {
  const catalog: EnvironmentCatalogState = {
    isReady,
    entries: new Map(
      [local, remote].map((id) => [
        id,
        { target: target(id), profile: Option.none(), enabled: true },
      ]),
    ),
  };
  const shell = (id: EnvironmentId): EnvironmentShellState =>
    has.includes(id)
      ? {
          ...EMPTY_SHELL_STATE,
          status: id === local || online ? "live" : "cached",
          snapshot: Option.some(list),
        }
      : EMPTY_SHELL_STATE;
  const registry = AtomRegistry.make({
    initialValues: [
      [environmentCatalog.catalogAtom, AsyncResult.success(catalog)],
      [
        environmentCatalog.stateAtom(remote),
        AsyncResult.success({ ...AVAILABLE_CONNECTION_STATE, desired: true, phase: "offline" }),
      ],
      [environmentShell.stateValueAtom(local), shell(local)],
      [environmentShell.stateValueAtom(remote), shell(remote)],
    ],
  });
  const value = registry.get(everyChatListKnownAtom);
  registry.dispose();
  return value;
}

it("only reports complete results when each machine has a live list", () => {
  expect(known([local, remote], false)).toBe(false);
  expect(known([])).toBe(false);
  expect(known([local])).toBe(false);
  expect(known([local, remote])).toBe(false);
  expect(known([local, remote], true, true)).toBe(true);
});
