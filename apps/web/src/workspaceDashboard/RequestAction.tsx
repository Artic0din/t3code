import type { ComponentProps } from "react";

import { Button } from "../components/ui/button";
import { cn } from "../lib/utils";

export function RequestAction({
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, "size">) {
  return <Button {...props} className={cn("max-w-full", className)} size="xs-multiline" />;
}
