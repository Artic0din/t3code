import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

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
  return (
    <div className={styles["pulse-disclosure"]}>
      <Collapsible defaultOpen={defaultOpen}>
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
        </CollapsibleTrigger>
        <CollapsiblePanel>{children}</CollapsiblePanel>
      </Collapsible>
    </div>
  );
}
