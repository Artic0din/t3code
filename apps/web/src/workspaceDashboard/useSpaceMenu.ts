/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { useNavigate, useParams } from "@tanstack/react-router";
import type { MouseEvent } from "react";

import { useSidebar } from "../components/ui/sidebar";
import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../contextMenuSource";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useProjectPin } from "../hooks/useProjectGroupUpdate";
import { readLocalApi } from "../localApi";
import { useEnvironments } from "../state/environments";
import type { Space } from "./model";

/** T3's project menu for a Space, and its actions for the Space's own page. */
export function useSpaceMenu(space: Space) {
  const navigate = useNavigate();
  const newThread = useNewThreadHandler();
  const { setOpenMobile } = useSidebar();
  const openMachine = useParams({ strict: false, select: (params) => params.environmentId });
  const { environments } = useEnvironments();
  const { toggleProjectGroupPin } = useProjectPin();
  // Older servers drop the pin. A disconnected or read-only machine explains itself in a toast.
  const canPin = space.copies.every((copy) => {
    const config = environments.find(
      (environment) => environment.environmentId === copy.environmentId,
    )?.serverConfig;
    return !config || config.environment.capabilities.projectOrganization === true;
  });

  function togglePin() {
    toggleProjectGroupPin({
      pinned: space.pinned,
      memberProjects: space.copies.map((copy) => ({
        ...copy,
        environmentLabel:
          environments.find((environment) => environment.environmentId === copy.environmentId)
            ?.label ?? null,
      })),
    });
  }
  function startThread() {
    const here = space.copies.find((copy) => copy.environmentId === openMachine);
    void newThread(here ? scopeProjectRef(here.environmentId, here.id) : space.ref);
  }
  function openSettings() {
    void navigate({ to: "/projects/$projectKey", params: { projectKey: space.key } });
  }
  async function open(event: MouseEvent) {
    const api = readLocalApi();
    if (!api) return;
    event.preventDefault();
    const clicked = await settlePromise(() =>
      api.contextMenu.show(
        [
          { id: "new-thread", label: "New thread" },
          ...(canPin
            ? [
                space.pinned
                  ? { id: "pin", label: "Unpin project", icon: "pin-off" }
                  : { id: "pin", label: "Pin project", icon: "pin" },
              ]
            : []),
          { id: "settings", label: "Project settings", icon: "settings" },
        ],
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      ),
    );
    if (clicked._tag === "Failure" || !clicked.value) return;
    setOpenMobile(false);
    if (clicked.value === "new-thread") startThread();
    else if (clicked.value === "pin") togglePin();
    else openSettings();
  }

  return {
    canPin,
    togglePin,
    openSettings,
    menuProps: {
      onContextMenu: (event: MouseEvent) => void open(event),
      onKeyDown: openContextMenuFromKeyboard,
    },
  };
}
