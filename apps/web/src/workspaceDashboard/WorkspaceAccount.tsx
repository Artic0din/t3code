import { useUser } from "@clerk/react";
import type { ReactNode } from "react";

import { AccountGivenNameContext } from "./accountGivenName";

export default function WorkspaceAccount({ children }: { readonly children: ReactNode }) {
  const { user } = useUser();
  return (
    <AccountGivenNameContext value={user?.firstName?.trim() || null}>
      {children}
    </AccountGivenNameContext>
  );
}
