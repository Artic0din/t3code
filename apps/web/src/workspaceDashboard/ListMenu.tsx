/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { ListFilterIcon } from "lucide-react";

import { Button } from "../components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSearchInput,
  MenuTrigger,
} from "../components/ui/menu";
import { isFiltering, SORTS, type Sorts } from "./sidebarLists";
import { listPrefs, useListPrefs } from "./workspaceSync";

const SORT_LABELS = { manual: "Manual", name: "Name", activity: "Last activity", agent: "Agent" };
export const STATUSES = [
  ["all", "All"],
  ["needs", "Needs me"],
  ["working", "Working"],
] as const;

/** A list's sorts and filter, behind one button in its header. */
export function ListMenu<Status extends string>({
  list,
  sorts,
  filter,
  onFilter,
  statuses,
}: {
  readonly list: "Spaces" | "Recents" | "Skills";
  readonly sorts: readonly { readonly list: keyof Sorts; readonly label: string }[];
  readonly filter: { readonly text: string; readonly status: Status };
  readonly onFilter: (filter: { readonly text: string; readonly status: Status }) => void;
  /** Each status the Show choice offers, with its label; left out with fewer than three. */
  readonly statuses: readonly (readonly [Status, string])[];
}) {
  const prefs = useListPrefs();
  const filtering = isFiltering(filter);
  return (
    // The section shows this only on hover, unless a filter is on or the menu is open.
    <span data-home-rail-reveal="" data-filtering={filtering || undefined}>
      <Menu>
        <MenuTrigger
          render={<Button variant={filtering ? "secondary" : "ghost"} size="icon-xs" />}
          aria-label={`Sort and filter ${list}`}
        >
          <ListFilterIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuSearchInput
            autoFocus
            value={filter.text}
            onChange={(event) => onFilter({ ...filter, text: event.currentTarget.value })}
            placeholder={`Filter ${list}`}
            aria-label={`Filter ${list}`}
          />
          {sorts.map((sort) => (
            <MenuGroup key={sort.list}>
              <MenuGroupLabel>{sort.label}</MenuGroupLabel>
              <MenuRadioGroup
                value={prefs.sorts[sort.list]}
                onValueChange={(by: Sorts[keyof Sorts]) => listPrefs.sort(sort.list, by)}
              >
                {SORTS[sort.list].map((by) => (
                  <MenuRadioItem key={by} value={by}>
                    {SORT_LABELS[by]}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
          ))}
          {statuses.length > 2 ? (
            <MenuGroup>
              <MenuGroupLabel>Show</MenuGroupLabel>
              <MenuRadioGroup
                value={filter.status}
                onValueChange={(status: Status) => onFilter({ ...filter, status })}
              >
                {statuses.map(([status, label]) => (
                  <MenuRadioItem key={status} value={status}>
                    {label}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
          ) : null}
        </MenuPopup>
      </Menu>
    </span>
  );
}
