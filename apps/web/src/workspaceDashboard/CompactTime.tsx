import { useRelativeTimeState } from "../hooks/useRelativeTimeState";

export function CompactTime({ timestamp }: { readonly timestamp: string }) {
  const relative = useRelativeTimeState(timestamp);
  if (relative.status !== "relative") return null;
  return (
    <>
      <span aria-hidden>{relative.value}</span>
      <span className="sr-only">{relative.label}</span>
    </>
  );
}
