/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import {
  closestCenter,
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { projectKey } from "@t3tools/client-runtime/state/entities";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { EllipsisIcon } from "lucide-react";
import { useId, useRef, useTransition, type MouseEvent, type ReactNode } from "react";

import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../contextMenuSource";
import { isMacPlatform } from "../lib/utils";
import { readLocalApi } from "../localApi";
import { groupSpaces, spaceNames } from "./groupSpaces";
import { InlineName } from "./InlineName";
import type { Space } from "./model";
import type { SpaceGroup } from "./spaceGroups";
import { CompactSpaceLink } from "./WorkspaceRows";
import { spaceGroups, useSpaceGroups, useUnsentGroupEdits } from "./workspaceSync";

/** What the owner is naming: a group, or a new one with the Space it was made for. */
export type Naming = { readonly rename: string } | { readonly create: Space | null };

export function SidebarSpaces({
  attention,
  groups,
  canOrderSpaces,
  canOrderGroups,
  naming,
  setNaming,
}: {
  readonly attention: ReadonlySet<Space>;
  readonly groups: ReturnType<typeof groupSpaces>;
  readonly canOrderSpaces: boolean;
  readonly canOrderGroups: boolean;
  readonly naming: Naming | null;
  readonly setNaming: (naming: Naming | null) => void;
}) {
  const order = useSpaceGroups();
  return (
    <>
      {groups.map(({ group, spaces }) => (
        <SpaceList
          attention={attention}
          key={group?.id ?? ""}
          group={group}
          spaces={spaces}
          canOrder={canOrderSpaces}
          isFirst={!canOrderGroups || order[0] === group}
          isLast={!canOrderGroups || order.at(-1) === group}
          isNaming={!!naming && "rename" in naming && naming.rename === group?.id}
          setNaming={setNaming}
        />
      ))}
      {naming && "create" in naming ? (
        <InlineName
          groupName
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
  attention,
  group,
  spaces,
  canOrder,
  isFirst,
  isLast,
  isNaming,
  setNaming,
}: {
  readonly attention: ReadonlySet<Space>;
  readonly group: SpaceGroup | null;
  readonly spaces: readonly Space[];
  readonly canOrder: boolean;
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
      const confirmed = await api.dialogs.confirm(
        `Delete the group "${group.name}"?\nIts Spaces stay in the list.`,
        { variant: "destructive" },
      );
      if (confirmed) spaceGroups.remove(group.id);
    }
  }
  const rows = spaces.map((space, index) => {
    // Pinned Spaces stay first, so a Space moves only among those pinned as it is.
    const next = (by: -1 | 1) => {
      const other = spaces[index + by];
      return canOrder && group && other?.pinned === space.pinned
        ? () => void spaceGroups.place(spaceNames(space), spaceNames(other))
        : undefined;
    };
    return {
      key: projectKey(space.ref),
      space,
      row: (
        <CompactSpaceLink
          needsAttention={attention.has(space)}
          space={space}
          onNewGroup={() => setNaming({ create: space })}
          moves={canOrder && group ? { up: next(-1), down: next(1) } : undefined}
        />
      ),
    };
  });
  const list =
    canOrder && group && spaces.length > 1 ? (
      <SortableSpaces labelId={labelId} rows={rows} />
    ) : (
      <ul aria-labelledby={group ? labelId : undefined}>
        {rows.map(({ key, row }) => (
          <li key={key}>{row}</li>
        ))}
      </ul>
    );
  if (!group) return list;
  return (
    <div data-home-space-group="">
      {isNaming ? (
        <InlineName
          groupName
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

const DRAG = { activationConstraint: { distance: 4 } };

// Pinned Spaces stay first, so a drag lands only among those pinned as the dragged one is.
const samePinned: CollisionDetection = (args) =>
  closestCenter({
    ...args,
    droppableContainers: args.droppableContainers.filter(
      ({ data }) => data.current?.["pinned"] === args.active.data.current?.["pinned"],
    ),
  });

/** Spaces of one group in the owner's order, which a drag changes. */
function SortableSpaces({
  labelId,
  rows,
}: {
  readonly labelId: string;
  readonly rows: readonly {
    readonly key: string;
    readonly space: Space;
    readonly row: ReactNode;
  }[];
}) {
  const sensors = useSensors(useSensor(PointerSensor, DRAG));
  const disarm = useRef<(() => void) | null>(null);
  function drop({ active, over }: DragEndEvent) {
    const from = rows.find(({ key }) => key === active.id)?.space;
    const onto = rows.find(({ key }) => key === over?.id)?.space;
    if (from && onto && from !== onto && from.pinned === onto.pinned) {
      void spaceGroups.place(spaceNames(from), spaceNames(onto));
    }
  }
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={samePinned}
      modifiers={[restrictToVerticalAxis, restrictToParentElement]}
      onDragStart={({ activatorEvent }: DragStartEvent) => {
        disarm.current?.();
        if (activatorEvent instanceof PointerEvent) {
          disarm.current = swallowNextClick(activatorEvent.pointerId);
        }
      }}
      onDragCancel={() => {
        disarm.current?.();
        disarm.current = null;
      }}
      onDragEnd={drop}
    >
      <SortableContext items={rows.map(({ key }) => key)} strategy={verticalListSortingStrategy}>
        <ul aria-labelledby={labelId}>
          {rows.map(({ key, space, row }) => (
            <SortableSpace key={key} id={key} pinned={space.pinned}>
              {row}
            </SortableSpace>
          ))}
        </ul>
      </SortableContext>
    </DndContext>
  );
}

function SortableSpace({
  id,
  pinned,
  children,
}: {
  readonly id: string;
  readonly pinned: boolean;
  readonly children: ReactNode;
}) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    data: { pinned },
  });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      data-dragging={isDragging || undefined}
      {...listeners}
    >
      {children}
    </li>
  );
}

/**
 * A drag released over a link must not follow it, and dnd-kit only stops the click's propagation.
 * Only the click from the drag's own pointer is swallowed; the next press or a cancel disarms it.
 */
function swallowNextClick(pointerId: number) {
  const swallow = (event: Event) => {
    if (!(event instanceof PointerEvent) || event.pointerId !== pointerId) return;
    event.preventDefault();
    stop();
  };
  const stop = () => {
    window.removeEventListener("click", swallow, true);
    window.removeEventListener("pointerdown", stop, true);
  };
  window.addEventListener("click", swallow, true);
  window.addEventListener("pointerdown", stop, true);
  return stop;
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
