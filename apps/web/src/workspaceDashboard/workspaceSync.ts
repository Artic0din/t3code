/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { useEffect, useSyncExternalStore } from "react";

import { toastManager } from "../components/ui/toast";
import { randomUUID } from "../lib/utils";
import { feedOrigin } from "./feedOrigin";
import { createFriday } from "./friday";
import { createListPrefs } from "./sidebarLists";
import { createSpaceGroups } from "./spaceGroups";

const SYNC_EVERY_MS = 60_000;
const request = (url: string, init?: RequestInit) => fetch(url, init);

const friday = createFriday({ storage: localStorage, origin: feedOrigin, request });
export const spaceGroups = createSpaceGroups({
  storage: localStorage,
  origin: feedOrigin,
  request,
  newId: randomUUID,
  onEdit: () => void spaceGroups.sync(),
  onInvalidName: (name) =>
    void toastManager.add({
      type: "error",
      title: "Couldn’t save this group name",
      description: JSON.stringify(name.slice(0, 64)),
    }),
  onConflict: () =>
    void toastManager.add({
      type: "error",
      title: "Kept the newer group change from another device",
    }),
  onMoveLost: () => void toastManager.add({ type: "error", title: "Move not saved" }),
});

export const useFriday = () => useSyncExternalStore(friday.subscribe, friday.read);
export const useUnsentGroupEdits = () =>
  useSyncExternalStore(spaceGroups.subscribe, spaceGroups.unsent);
export const useSpaceGroups = () => useSyncExternalStore(spaceGroups.subscribe, spaceGroups.read);
export const useCanMoveSpaces = () =>
  useSyncExternalStore(spaceGroups.subscribe, spaceGroups.canMove);
export const listPrefs = createListPrefs(localStorage);
export const useListPrefs = () => useSyncExternalStore(listPrefs.subscribe, listPrefs.read);

/** Keeps the assistant's chat and the Space groups matched with the owner's other machines. */
export function useWorkspaceSync() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls a server outside the app while the dashboard is open
  useEffect(() => {
    const sync = () => {
      void friday.sync();
      void spaceGroups.sync();
    };
    sync();
    const timer = setInterval(sync, SYNC_EVERY_MS);
    window.addEventListener("focus", sync);
    window.addEventListener("online", sync);
    window.addEventListener("storage", spaceGroups.reload);
    window.addEventListener("storage", listPrefs.reload);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", sync);
      window.removeEventListener("online", sync);
      window.removeEventListener("storage", spaceGroups.reload);
      window.removeEventListener("storage", listPrefs.reload);
    };
  }, []);
}
