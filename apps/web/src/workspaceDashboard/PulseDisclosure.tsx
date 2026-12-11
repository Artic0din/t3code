/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../components/ui/collapsible";
import styles from "./pulse.module.css";

export function PulseDisclosure({
  title,
  detail,
  children,
  defaultOpen,
}: {
  title: ReactNode;
  detail?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen ?? false);
  return (
    <div className={styles["pulse-disclosure"]}>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="group flex w-full items-center gap-2 px-4 py-2 text-start">
          <ChevronRightIcon
            aria-hidden
            className="size-3 shrink-0 text-muted-foreground group-aria-expanded:rotate-90"
          />
          <span>{title}</span>
          {detail === undefined ? null : (
            <small className="font-mono text-2xs text-muted-foreground before:me-2 before:content-['·']">
              {detail}
            </small>
          )}
          {/* Its expanded state already tells assistive tech, so the label stays out of its name. */}
          {open ? (
            <small aria-hidden className="ms-auto text-2xs text-muted-foreground">
              Hide
            </small>
          ) : null}
        </CollapsibleTrigger>
        <CollapsiblePanel>{children}</CollapsiblePanel>
      </Collapsible>
    </div>
  );
}
