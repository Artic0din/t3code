import { useEffect, useState } from "react";

/** Sends under a name no other window sends under at the same time. */
export async function withSendLock(name: string, send: () => Promise<void>): Promise<void> {
  // shortcut: browsers only lock over HTTPS or on localhost, so elsewhere the shared command ID
  // alone stops a second copy. Serve the app over HTTPS to wait for the other window too.
  await (window.navigator.locks ? window.navigator.locks.request(name, send) : send());
}

/**
 * Whether the send under `name` that started at `at` is still going in any window. A window that
 * closes lets go of its lock. `here` answers for this window where the browser has no locks.
 */
export function useSendGoing(name: string, at: number | undefined, here: boolean): boolean {
  const [ended, setEnded] = useState<string>();
  const send = name + at;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- waits for the browser lock another window may hold, and stops waiting on unmount
  useEffect(() => {
    if (at === undefined || !window.navigator.locks) return;
    const controller = new AbortController();
    window.navigator.locks
      .request(name, { mode: "shared", signal: controller.signal }, () => setEnded(name + at))
      .catch(() => undefined); // It was told to stop waiting.
    return () => controller.abort();
  }, [name, at]);
  if (at === undefined) return false;
  return window.navigator.locks ? ended !== send : here;
}
