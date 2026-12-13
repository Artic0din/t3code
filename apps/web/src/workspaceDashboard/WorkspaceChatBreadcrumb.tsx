/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { ChevronRightIcon } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";

import { ProjectFavicon } from "../components/ProjectFavicon";
import { MiddleTruncate } from "../components/ui/middle-truncate";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { useProject, useQuietThreadShell } from "../state/entities";

import { isWorkspaceProject, spaceHolds } from "./model";
import { useWorkspace } from "./useWorkspace";

const chatHeaderList = "[data-chat-header] nav > ol";
// An icon, then a name, then a separator. Only T3's project item looks like this: the parent
// thread's has no icon, and the title is the current item.
const iconThenName =
  '> button > :not([data-slot="workspace-breadcrumb-text"]):first-child ~ [data-slot="workspace-breadcrumb-text"]';
const projectItem = `:scope > li:not([aria-current]):has(${iconThenName}):has(+ li[aria-hidden="true"])`;

/** T3's project item in the open chat's header, or null while there is none to replace. */
function useStockProjectItem() {
  const [item, setItem] = useState<HTMLElement | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- T3 renders the header, so only the DOM says when it mounts or changes
  useLayoutEffect(() => {
    const find = () => {
      observer.disconnect();
      const list = document.querySelector(chatHeaderList);
      if (list === null) observer.observe(document.body, { childList: true, subtree: true });
      // Only the header's own ancestors, so a streaming chat never wakes this.
      for (let node: Element | null = list; node; node = node.parentElement) {
        observer.observe(node, { childList: true });
      }
      return list?.querySelector<HTMLElement>(projectItem) ?? null;
    };
    // Before paint, so T3's item does not flash.
    const observer = new MutationObserver(() => {
      const found = find();
      flushSync(() => setItem(found));
    });
    // oxlint-disable-next-line react/set-state-in-effect -- The header is already in the DOM, and this shows before paint.
    setItem(find());
    return () => observer.disconnect();
  }, []);
  return item;
}

/** Shows `Spaces › <Space> › title` in T3's chat header, in place of its New thread button. */
export function WorkspaceChatBreadcrumb() {
  const { shownTarget } = useShownThreadRouteTarget();
  const threadRef = shownTarget?.kind === "server" ? shownTarget.threadRef : null;
  const thread = useQuietThreadShell(threadRef);
  const project = useProject(thread && scopeProjectRef(thread.environmentId, thread.projectId));
  return threadRef && project && isWorkspaceProject(project) ? (
    <SpaceCrumbs threadRef={threadRef} project={project} />
  ) : null;
}

function SpaceCrumbs({
  threadRef,
  project,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly project: EnvironmentProject;
}) {
  const { spaces } = useWorkspace().workspace;
  const matchesThread = ({ ref }: { readonly ref: ScopedThreadRef }) =>
    ref.environmentId === threadRef.environmentId && ref.threadId === threadRef.threadId;
  const space =
    spaces.find(
      ({ lead, leadChildren }) => (lead && matchesThread(lead)) || leadChildren.some(matchesThread),
    ) ??
    spaces.find((candidate) =>
      spaceHolds(candidate, { environmentId: project.environmentId, projectId: project.id }),
    );
  const stockItem = useStockProjectItem();
  const list = stockItem?.parentElement;
  const separator = stockItem?.nextElementSibling;
  if (!space || !stockItem || !list || !separator) return null;
  return createPortal(
    <SpaceCrumbItems
      space={space.project}
      list={list}
      stockItem={stockItem}
      stockSeparator={separator}
    />,
    list,
  );
}

function SpaceCrumbItems({
  space,
  list,
  stockItem,
  stockSeparator,
}: {
  readonly space: EnvironmentProject;
  readonly list: Element;
  readonly stockItem: Element;
  readonly stockSeparator: Element;
}) {
  const spacesRef = useRef<HTMLLIElement>(null);
  const spaceRef = useRef<HTMLLIElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a portal appends to T3's list, and these items come first for the keyboard and VoiceOver
  useLayoutEffect(() => {
    const stock = [stockItem, stockSeparator];
    for (const element of stock) element.setAttribute("data-workspace-replaced-crumb", "");
    if (spacesRef.current && spaceRef.current) list.prepend(spacesRef.current, spaceRef.current);
    return () => {
      for (const element of stock) element.removeAttribute("data-workspace-replaced-crumb");
    };
  }, [list, stockItem, stockSeparator]);
  return (
    <>
      <li ref={spacesRef} data-workspace-crumb="" className="shrink-0">
        <Link to="/spaces">Spaces</Link>
        <ChevronRightIcon aria-hidden className="size-3 shrink-0" />
      </li>
      <li ref={spaceRef} data-workspace-crumb="" className="min-w-0">
        <Link
          to="/spaces/$environmentId/$projectId"
          params={{ environmentId: space.environmentId, projectId: space.id }}
        >
          <ProjectFavicon project={space} className="size-3.5 shrink-0" />
          <MiddleTruncate
            data-slot="workspace-breadcrumb-text"
            value={space.title}
            showTitle={false}
            variant="cap-aligned"
          />
        </Link>
        <ChevronRightIcon aria-hidden className="size-3 shrink-0" />
      </li>
    </>
  );
}
