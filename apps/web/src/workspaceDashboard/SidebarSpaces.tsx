/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { projectKey } from "@t3tools/client-runtime/state/entities";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { EllipsisIcon } from "lucide-react";
import { useId, useTransition, type MouseEvent } from "react";

import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../contextMenuSource";
import { isMacPlatform } from "../lib/utils";
import { readLocalApi } from "../localApi";
import { groupSpaces, spaceNames } from "./groupSpaces";
import { InlineName } from "./InlineName";
import type { Space } from "./model";
import type { SpaceGroup } from "./spaceGroups";
import { CompactSpaceLink } from "./WorkspaceRows";
import { spaceGroups, useUnsentGroupEdits } from "./workspaceSync";

/** What the owner is naming: a group, or a new one with the Space it was made for. */
export type Naming = { readonly rename: string } | { readonly create: Space | null };

export function SidebarSpaces({
  groups,
  naming,
  setNaming,
}: {
  readonly groups: ReturnType<typeof groupSpaces>;
  readonly naming: Naming | null;
  readonly setNaming: (naming: Naming | null) => void;
}) {
  return (
    <>
      {groups.map(({ group, spaces }, index) => (
        <SpaceList
          key={group?.id ?? ""}
          group={group}
          spaces={spaces}
          isFirst={index === 1}
          isLast={index === groups.length - 1}
          isNaming={!!naming && "rename" in naming && naming.rename === group?.id}
          setNaming={setNaming}
        />
      ))}
      {naming && "create" in naming ? (
        <InlineName
          label="Group name"
          onDone={(name) => {
            setNaming(null);
            const made = name && spaceGroups.create(name);
            if (made && naming.create) spaceGroups.assign(spaceNames(naming.create), made);
          }}
        />
      ) : null}
    </>
  );
}

function SpaceList({
  group,
  spaces,
  isFirst,
  isLast,
  isNaming,
  setNaming,
}: {
  readonly group: SpaceGroup | null;
  readonly spaces: readonly Space[];
  readonly isFirst: boolean;
  readonly isLast: boolean;
  readonly isNaming: boolean;
  readonly setNaming: (naming: Naming | null) => void;
}) {
  const labelId = useId();
  async function openMenu(event: MouseEvent, at: { readonly x: number; readonly y: number }) {
    const api = readLocalApi();
    if (!api || !group) return;
    event.preventDefault();
    const clicked = await settlePromise(() =>
      api.contextMenu.show(
        [
          { id: "rename", label: "Rename", icon: "pencil" },
          { id: "up", label: "Move up", disabled: isFirst },
          { id: "down", label: "Move down", disabled: isLast },
          {
            id: "delete",
            label: "Delete",
            icon: "trash",
            destructive: true,
            separatorBefore: true,
          },
        ],
        at,
        contextMenuSourceOf(event),
      ),
    );
    if (clicked._tag === "Failure") return;
    if (clicked.value === "rename") setNaming({ rename: group.id });
    else if (clicked.value === "up") spaceGroups.move(group.id, -1);
    else if (clicked.value === "down") spaceGroups.move(group.id, 1);
    else if (clicked.value === "delete") {
      const confirmed =
        spaces.length === 0 ||
        (await api.dialogs.confirm(
          `Delete the group "${group.name}"?\nIts Spaces stay in the list.`,
          { variant: "destructive" },
        ));
      if (confirmed) spaceGroups.remove(group.id);
    }
  }
  const list = (
    <ul aria-labelledby={group ? labelId : undefined}>
      {spaces.map((space) => (
        <li key={projectKey(space.ref)}>
          <CompactSpaceLink space={space} onNewGroup={() => setNaming({ create: space })} />
        </li>
      ))}
    </ul>
  );
  if (!group) return list;
  return (
    <div data-home-space-group="">
      {isNaming ? (
        <InlineName
          label="Group name"
          initial={group.name}
          onDone={(name) => {
            setNaming(null);
            if (name && name !== group.name) spaceGroups.rename(group.id, name);
          }}
        />
      ) : (
        <div
          data-home-rail-space-label=""
          onContextMenu={(event) => void openMenu(event, { x: event.clientX, y: event.clientY })}
        >
          <span id={labelId}>{group.name}</span>
          <button
            type="button"
            aria-label={`Group actions for ${group.name}`}
            onKeyDown={openContextMenuFromKeyboard}
            onClick={(event) => {
              const bounds = event.currentTarget.getBoundingClientRect();
              void openMenu(event, { x: bounds.left, y: bounds.bottom });
            }}
          >
            <EllipsisIcon />
          </button>
        </div>
      )}
      {list}
    </div>
  );
}

/** Why the latest group edits are only on this machine. */
export function GroupSync() {
  const unsent = useUnsentGroupEdits();
  const [isTrying, startTrying] = useTransition();
  const label = {
    again: "Waiting to sync",
    refused: "Not synced",
    off: isMacPlatform(navigator.platform) ? "On this Mac only" : "On this device only",
  };
  return (
    <>
      <p role="status">{unsent ? <span data-home-rail-sync="">{label[unsent]}</span> : null}</p>
      {unsent === "refused" ? (
        <button
          type="button"
          data-home-rail-retry=""
          disabled={isTrying}
          onClick={() =>
            startTrying(async () => {
              await spaceGroups.sync();
            })
          }
        >
          Try again
        </button>
      ) : null}
    </>
  );
}
