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
import { isFiltering, type ListFilter } from "./sidebarLists";
import { SORTS, type Sorts } from "./spaceGroups";
import { spaceGroups, useListSorts } from "./workspaceSync";

const SORT_LABELS = { manual: "Manual", name: "Name", activity: "Last activity" } as const;
const STATUS_LABELS = { all: "All", needs: "Needs me", working: "Working" } as const;

/** A section's sorts and filter, behind one button in its header. */
export function ListMenu({
  list,
  sorts,
  filter,
  onFilter,
}: {
  readonly list: string;
  readonly sorts: readonly { readonly list: keyof Sorts; readonly label: string }[];
  readonly filter: ListFilter;
  readonly onFilter: (filter: ListFilter) => void;
}) {
  const chosen = useListSorts();
  const filtering = isFiltering(filter);
  return (
    <Menu>
      <MenuTrigger
        render={<Button variant={filtering ? "secondary" : "ghost"} size="icon-xs" />}
        aria-label={`Sort and filter ${list}`}
        data-filtering={filtering || undefined}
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
              value={chosen[sort.list]}
              onValueChange={(by: Sorts[keyof Sorts]) => spaceGroups.sort(sort.list, by)}
            >
              {SORTS[sort.list].map((by) => (
                <MenuRadioItem key={by} value={by}>
                  {SORT_LABELS[by]}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuGroup>
        ))}
        <MenuGroup>
          <MenuGroupLabel>Show</MenuGroupLabel>
          <MenuRadioGroup
            value={filter.status}
            onValueChange={(status: ListFilter["status"]) => onFilter({ ...filter, status })}
          >
            {(["all", "needs", "working"] as const).map((status) => (
              <MenuRadioItem key={status} value={status}>
                {STATUS_LABELS[status]}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
