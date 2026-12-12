import { useRef } from "react";

import { validGroupName } from "./spaceGroups";

/** Names something in place. `onDone` gets null when the owner backs out. */
export function InlineName({
  label,
  groupName = false,
  initial = "",
  onDone,
}: {
  readonly label: string;
  readonly groupName?: boolean;
  readonly initial?: string;
  readonly onDone: (name: string | null) => void;
}) {
  // Enter and Escape blur the input as it unmounts; that blur must not finish it again.
  const finished = useRef(false);
  function finish(name: string | null) {
    if (finished.current) return;
    if (groupName && name && !validGroupName(name)) return;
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
      maxLength={groupName ? 256 : undefined}
      pattern={groupName ? "[^\\x00-\\x1F\\x7F]*" : undefined}
      onInvalid={(event) => event.currentTarget.focus()}
      defaultValue={initial}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={(event) => {
        if (event.currentTarget.reportValidity()) finish(event.currentTarget.value.trim() || null);
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter" && event.currentTarget.reportValidity())
          finish(event.currentTarget.value.trim() || null);
        else if (event.key === "Escape") finish(null);
        else return;
        event.preventDefault();
      }}
    />
  );
}
