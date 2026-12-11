import type { ComponentProps } from "react";

import { Button } from "../components/ui/button";

export function RequestAction(props: Omit<ComponentProps<typeof Button>, "size">) {
  return <Button {...props} size="sm-multiline" data-workspace-request-action="" />;
}
