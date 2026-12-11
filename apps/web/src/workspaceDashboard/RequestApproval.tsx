import {
  type ThreadPendingApproval,
  fullAccessOverrideExplanation,
} from "@t3tools/client-runtime/state/thread-requests";
import type { ProviderApprovalOption } from "@t3tools/contracts";

import { T, msg, useGT, useMessages } from "gt-react";

import { TerminalIcon } from "lucide-react";
import { ApprovalText } from "../components/chat/ApprovalText";
import { PushHooksApprovalDetails } from "../components/chat/PushHooksApprovalDetails";
import { requestBriefClass } from "./requestStyles";

export function dashboardApprovalOptions(
  options: ThreadPendingApproval["options"],
  m: ReturnType<typeof useMessages>,
): readonly ProviderApprovalOption[] {
  const order = ["accept", "acceptForSession", "acceptAlways", "decline", "cancel"];
  if (options)
    return options.toSorted(
      (left, right) => order.indexOf(left.decision) - order.indexOf(right.decision),
    );
  return [
    {
      decision: "accept",
      label: m(msg({ context: "verb, response to an approval request" })`Approve`),
    },
    {
      decision: "decline",
      label: m(msg({ context: "verb, response to an approval request" })`Decline`),
    },
  ];
}

export function ApprovalDetails({ approval }: { readonly approval: ThreadPendingApproval }) {
  const m = useMessages();
  const gt = useGT();
  if (
    !approval.appName &&
    !approval.pushHooks &&
    !approval.detail &&
    !approval.reason &&
    !approval.fullAccessOverride
  )
    return null;

  return (
    <div className={`${requestBriefClass} flex flex-col gap-2 text-muted-foreground`}>
      {approval.requestKind === "command" ? (
        <span data-workspace-request-label="">
          <TerminalIcon aria-hidden />
          <T>Run command</T>
        </span>
      ) : approval.appName ? (
        <span>{approval.appName}</span>
      ) : null}
      {approval.pushHooks ? (
        <PushHooksApprovalDetails pushHooks={approval.pushHooks} />
      ) : approval.detail ? (
        <ApprovalText
          text={approval.detail}
          label={gt`Approval details`}
          className={
            approval.requestKind === "command"
              ? "rounded-md bg-(--dashboard-band) px-2.75 py-2.25"
              : ""
          }
        />
      ) : null}
      {approval.reason ? <p>{approval.reason}</p> : null}
      {approval.fullAccessOverride ? (
        <p>{fullAccessOverrideExplanation(approval.fullAccessOverride, m)}</p>
      ) : null}
    </div>
  );
}
