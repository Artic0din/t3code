import { useRelativeTimeState } from "../hooks/useRelativeTimeState";

// Use a live clock because the compiler caches inline formatting on the timestamp.
export function RelativeTime(props: { timestamp: string; compact?: boolean }) {
  const relative = useRelativeTimeState(props.timestamp);
  if (relative.status !== "relative") return null;
  return props.compact ? (
    <>
      <span aria-hidden>{relative.value}</span>
      <span className="sr-only">{relative.label}</span>
    </>
  ) : (
    relative.label
  );
}
