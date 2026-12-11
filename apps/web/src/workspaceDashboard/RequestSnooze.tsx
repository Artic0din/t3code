import type { RequestNominee } from "./RequestQueue";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useGT, useMessages } from "gt-react";

import { BellIcon } from "lucide-react";
import { useState } from "react";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../components/ui/menu";

import { toastManager } from "../components/ui/toast";
import { resolveSnoozePresets } from "../components/Sidebar.snooze";
import { useClientSettings } from "../hooks/useSettings";
import { useThreadActions } from "../hooks/useThreadActions";
import { useHiddenRequests } from "./hiddenRequests";
import { requestKey } from "./model";

export function SnoozeRequest({
  request,
  disabled,
  snoozesThread,
}: {
  readonly request: RequestNominee;
  readonly disabled: boolean;
  /** T3 refuses to snooze a thread that waits for an approval, so those hide on this device. */
  readonly snoozesThread: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const format = useClientSettings((settings) => settings.timestampFormat);
  const { snoozeThread } = useThreadActions();
  const { hide } = useHiddenRequests();
  const [presets, setPresets] = useState<ReturnType<typeof resolveSnoozePresets>>([]);
  return (
    <Menu
      onOpenChange={(open) => {
        if (open) setPresets(resolveSnoozePresets(new Date(), format, request.ref.environmentId));
      }}
    >
      <MenuTrigger
        render={
          <button
            type="button"
            data-workspace-request-utility=""
            aria-label={gt`Snooze`}
            disabled={disabled}
          />
        }
      >
        <BellIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup>
        {presets.map((preset) => (
          <MenuItem
            key={preset.id}
            onClick={async () => {
              if (!snoozesThread) {
                hide(requestKey(request), Date.parse(preset.snoozedUntil));
                return;
              }
              const result = await snoozeThread(request.ref, preset.snoozedUntil);
              if (result._tag === "Failure") {
                toastManager.add({
                  type: "error",
                  title: gt`Failed to snooze thread`,
                  description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "",
                });
              }
            }}
          >
            {preset.label}
            <span className="ms-auto text-muted-foreground">{preset.whenLabel}</span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}
