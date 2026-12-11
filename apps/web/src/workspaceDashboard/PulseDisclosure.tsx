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
        <CollapsibleTrigger className="group flex w-full items-center gap-2 px-4.5 py-3 text-start text-sm">
          <ChevronRightIcon
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground group-aria-expanded:rotate-90"
          />
          <span>{title}</span>
          {detail === undefined ? null : (
            <small className="ms-auto text-muted-foreground">{detail}</small>
          )}
        </CollapsibleTrigger>
        <CollapsiblePanel>{children}</CollapsiblePanel>
      </Collapsible>
    </div>
  );
}
