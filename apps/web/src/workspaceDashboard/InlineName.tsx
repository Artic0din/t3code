import { useRef } from "react";

/** Names something in place. `onDone` gets null when the owner backs out. */
export function InlineName({
  label,
  initial = "",
  onDone,
}: {
  readonly label: string;
  readonly initial?: string;
  readonly onDone: (name: string | null) => void;
}) {
  // Enter and Escape blur the input as it unmounts; that blur must not finish it again.
  const finished = useRef(false);
  function finish(name: string | null) {
    if (finished.current) return;
    finished.current = true;
    onDone(name);
  }
  return (
    <input
      autoFocus
      data-home-rail-name=""
      dir="auto"
      aria-label={label}
      placeholder={label}
      defaultValue={initial}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={(event) => finish(event.currentTarget.value.trim() || null)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter") finish(event.currentTarget.value.trim() || null);
        else if (event.key === "Escape") finish(null);
        else return;
        event.preventDefault();
      }}
    />
  );
}
