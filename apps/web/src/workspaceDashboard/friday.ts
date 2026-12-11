import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const chat = Schema.Struct({ environmentId: EnvironmentId, threadId: ThreadId });
const decodeChat = Schema.decodeUnknownOption(chat);
const decodeSaved = Schema.decodeUnknownOption(Schema.fromJsonString(chat));
const STORAGE_KEY = "t3code:workspace-friday:v1";

/** Which chat is the assistant's right now: the last good answer, or null when it is not set up. */
export function createFriday(deps: {
  readonly storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  readonly origin: () => Promise<string | null>;
  readonly request: (url: string, init?: RequestInit) => Promise<Response>;
}) {
  const listeners = new Set<() => void>();
  let current: ScopedThreadRef | null = Option.getOrNull(
    decodeSaved(deps.storage.getItem(STORAGE_KEY)),
  );
  function set(next: ScopedThreadRef | null) {
    if (next?.threadId === current?.threadId && next?.environmentId === current?.environmentId)
      return;
    current = next;
    try {
      if (next) deps.storage.setItem(STORAGE_KEY, JSON.stringify(next));
      else deps.storage.removeItem(STORAGE_KEY);
    } catch {
      // Storage is full or blocked: the answer still holds until the app closes.
    }
    for (const listener of listeners) listener();
  }
  return {
    read: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async sync() {
      try {
        const origin = await deps.origin();
        if (origin === null) return;
        const response = await deps.request(new URL("/v1/friday", origin).href, {
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
        });
        if (response.status === 404) set(null);
        if (!response.ok) return;
        const found = Option.getOrNull(decodeChat(await response.json()));
        if (found) set(found);
      } catch {
        // Offline: keep the last good answer.
      }
    },
  };
}
