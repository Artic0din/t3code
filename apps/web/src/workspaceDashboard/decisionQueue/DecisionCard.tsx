/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import {
  BellIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleSlashIcon,
  MessageSquareIcon,
  ReplyIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";

import { ClockTime } from "../RequestReceipt";
import { useSendGoing } from "../sendLock";
import {
  decisionAnchor,
  decisionRevision,
  dismissReasonLabels,
  dismissReasons,
  type DecisionCardView,
  type DismissReason,
  type OpenDecisionCard,
} from "./model";
import { usePendingSends, writePendingSend } from "./pendingSend";
import { sendLockName, type DecisionQueueActions } from "./useDecisionQueue";

import "./decisionCard.css";

const kindLabels = {
  decision: "Decision",
  review: "Ready to review",
  "follow-up": "Follow-up",
  draft: "Draft",
  "personal-action": "Personal action",
};
const snoozeOptions = [
  { label: "1 hour", delay: 3_600_000 },
  { label: "4 hours", delay: 14_400_000 },
  { label: "1 day", delay: 86_400_000 },
];

function keyOptions(options: NonNullable<OpenDecisionCard["candidate"]["options"]>) {
  const occurrences = new Map<string, number>();
  return options.map((option, index) => {
    const content = JSON.stringify([option.label, option.instruction]);
    const occurrence = occurrences.get(content) ?? 0;
    occurrences.set(content, occurrence + 1);
    return { option, key: JSON.stringify([content, occurrence]), primary: index === 0 };
  });
}

type Panel =
  | { readonly type: "reply" }
  | { readonly type: "confirm"; readonly text: string; readonly revision: string }
  | { readonly type: "dismiss" }
  | { readonly type: "snooze" }
  | { readonly type: "handled" };

interface DecisionCardProps {
  readonly card: DecisionCardView;
  readonly actions: DecisionQueueActions;
  readonly focused?: boolean;
  readonly projectLabel?: string;
  readonly threadLabel?: string;
  readonly projectMark?: ReactNode;
  readonly threadLink?: ReactNode;
  readonly canSend?: boolean;
}

type Confirmation = Extract<Panel, { type: "confirm" }>;

export function DecisionCard({
  card,
  actions,
  focused = false,
  projectLabel,
  threadLabel,
  projectMark,
  threadLink,
  canSend = true,
}: DecisionCardProps) {
  const node = useRef<HTMLElement>(null);
  const titleId = useId();
  const anchor = decisionAnchor(card);
  const sent = card.status === "sent";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses and scrolls the card targeted by the sidebar after it commits
  useEffect(() => {
    if (!focused || node.current?.id !== anchor) return;
    node.current.focus({ preventScroll: true });
    node.current.scrollIntoView({ block: "nearest" });
  }, [anchor, focused]);

  const heading = (
    <>
      <span data-decision-project-mark="">{projectMark ?? <MessageSquareIcon aria-hidden />}</span>
      <h3 id={titleId}>{card.title}</h3>
    </>
  );

  return (
    <article id={anchor} ref={node} tabIndex={-1} aria-labelledby={titleId} data-decision-card="">
      {sent ? (
        <header>{heading}</header>
      ) : (
        <OpenControls
          key={card.key}
          heading={heading}
          card={card}
          actions={actions}
          projectLabel={projectLabel}
          threadLabel={threadLabel}
          threadLink={threadLink}
          canSend={canSend && actions.canSend}
        />
      )}
      {sent && (
        <div data-decision-receipt="">
          <CheckIcon aria-hidden />
          <span role="status">
            {threadLabel ? `Sent to ${threadLabel}` : "Sent to thread"}
            {actions.unsavedReceipts.has(card.receipt.eventId) && (
              <>
                {" · "}
                Receipt couldn’t be saved.
              </>
            )}
          </span>
          <ClockTime at={card.receipt.at} />
          {threadLink}
        </div>
      )}
    </article>
  );
}

function OpenControls({
  heading,
  card,
  actions,
  projectLabel,
  threadLabel,
  threadLink,
  canSend,
}: {
  readonly heading: ReactNode;
  readonly card: OpenDecisionCard;
  readonly actions: DecisionQueueActions;
  readonly projectLabel?: string | undefined;
  readonly threadLabel?: string | undefined;
  readonly threadLink?: ReactNode;
  readonly canSend: boolean;
}) {
  const unsent = usePendingSends()[card.key];
  const revision = decisionRevision(card);
  const current = unsent?.revision === revision;
  // Nothing until the user opens or closes a panel, so an unsent reply opens its own.
  const [chosen, setPanel] = useState<Panel | null>();
  const panel: Panel | null =
    chosen !== undefined || !unsent
      ? (chosen ?? null)
      : current
        ? { type: "confirm", text: unsent.text, revision }
        : { type: "reply" };
  const [typed, setText] = useState<string>();
  const text = typed ?? unsent?.text ?? "";
  const [note, setNote] = useState("");
  const [reason, setReason] = useState<DismissReason>();
  const [sendingHere, setSending] = useState(false);
  const sending =
    useSendGoing(sendLockName(card.key), unsent?.refused ? undefined : unsent?.at, sendingHere) ||
    sendingHere;
  const [failure, setError] = useState("");
  const replying = panel?.type === "reply" || panel?.type === "confirm";
  // This one goes as another message, since it answers something newer.
  const mayRepeat = panel?.type === "confirm" && unsent && !current && !unsent.refused;
  const error = failure || (replying && unsent && !sending && !mayRepeat ? unsentMessage() : "");
  const panelId = useId();
  const panelNode = useRef<HTMLDivElement>(null);
  const panelTrigger = useRef<HTMLElement | null>(null);
  const sendingRef = useRef(false);
  const { candidate } = card;
  const isPersonal = candidate.owner === "personal";
  const options = keyOptions(candidate.options ?? []);
  const snoozeLabel = "Snooze";
  const dismissLabel = "Dismiss";
  const handledLabel = "Mark handled";

  const panelType = panel?.type;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus to the panel the user opened after it commits
  useEffect(() => {
    if (panelType && panelTrigger.current) panelNode.current?.focus();
  }, [panelType]);

  function unsentMessage() {
    if (!current) {
      const chat = threadLabel ?? "its chat";
      const arrived = unsent?.refused ? "" : ", and it may have arrived";
      return `You wrote this for another chat or an earlier version${arrived}. Check it before sending it to ${chat}.`;
    }
    return unsent?.refused ? "Couldn’t send the reply." : "Couldn’t confirm the reply was sent.";
  }

  function switchPanel(next: Panel | null) {
    if (sendingRef.current) return;
    if (!panel && next && document.activeElement instanceof HTMLElement) {
      panelTrigger.current = document.activeElement;
    } else if (!next) {
      panelTrigger.current?.focus();
    }
    setError("");
    setPanel(next);
    if (next?.type === "dismiss") {
      setNote("");
      setReason(undefined);
    }
  }

  function prepare(instruction: string) {
    const text = instruction.trim();
    if (text) switchPanel({ type: "confirm", text, revision });
  }

  function apply(action: () => void) {
    try {
      action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn’t update this decision.");
    }
  }

  function discard() {
    writePendingSend(card.key, null);
    setText(undefined);
    switchPanel(null);
  }

  async function confirm(confirmed: Confirmation) {
    if (sendingRef.current || !canSend) return;
    // Keeps the reply on show, even if its card changes before the host answers.
    setPanel(confirmed);
    if (confirmed.revision !== revision) {
      setText(confirmed.text);
      setPanel({ type: "reply" });
      setError("This decision changed. Review the latest details before sending a reply.");
      return;
    }
    sendingRef.current = true;
    setSending(true);
    setError("");
    try {
      await actions.send(card, confirmed.text, unsent?.clientRequestId);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn’t send the reply.");
    }
    sendingRef.current = false;
    setSending(false);
  }

  return (
    <>
      <header>
        {heading}
        <div data-decision-icon-actions="">
          <SharedTooltipTrigger
            label={snoozeLabel}
            render={
              <button
                type="button"
                aria-label={snoozeLabel}
                aria-controls={panelId}
                aria-expanded={panelType === "snooze"}
                disabled={sending}
                onClick={() => switchPanel({ type: "snooze" })}
              >
                <BellIcon aria-hidden />
              </button>
            }
          />
          <SharedTooltipTrigger
            label={dismissLabel}
            render={
              <button
                type="button"
                aria-label={dismissLabel}
                aria-controls={panelId}
                aria-expanded={panelType === "dismiss"}
                disabled={sending}
                onClick={() => switchPanel({ type: "dismiss" })}
              >
                <CircleSlashIcon aria-hidden />
              </button>
            }
          />
          <SharedTooltipTrigger
            label={handledLabel}
            render={
              <button
                type="button"
                aria-label={handledLabel}
                aria-controls={panelId}
                aria-expanded={panelType === "handled"}
                disabled={sending}
                onClick={() => switchPanel({ type: "handled" })}
              >
                <CheckIcon aria-hidden />
              </button>
            }
          />
        </div>
      </header>
      <div data-decision-body="">
        <p data-decision-context="">
          {projectLabel && (
            <>
              <strong>{projectLabel}</strong>
              <ChevronRightIcon aria-hidden />{" "}
            </>
          )}
          {kindLabels[candidate.kind]}
        </p>
        {candidate.summary && <p>{candidate.summary}</p>}
        {candidate.draftText && <p data-decision-draft="">{candidate.draftText}</p>}
        {(threadLink || (!isPersonal && canSend)) && (
          <div data-decision-actions="">
            {!isPersonal && canSend && (
              <>
                {options.map(({ option, key, primary }) => (
                  <button
                    type="button"
                    key={key}
                    data-primary={primary ? "" : undefined}
                    disabled={sending}
                    onClick={() => prepare(option.instruction)}
                  >
                    {option.label}
                  </button>
                ))}
                <button
                  type="button"
                  aria-controls={panelId}
                  aria-expanded={panelType === "reply"}
                  disabled={sending}
                  onClick={() => switchPanel({ type: "reply" })}
                >
                  <ReplyIcon aria-hidden />
                  {options.length ? "Other…" : "Reply"}
                </button>
              </>
            )}
            {threadLink}
          </div>
        )}
        <div
          id={panelId}
          ref={panelNode}
          tabIndex={-1}
          data-decision-panel=""
          hidden={!panel}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !sendingRef.current) {
              event.stopPropagation();
              switchPanel(null);
            }
          }}
        >
          {panel?.type === "reply" && (
            <>
              <label>
                Reply
                <textarea
                  value={text}
                  maxLength={8_192}
                  rows={3}
                  onChange={(event) => setText(event.target.value)}
                />
              </label>
              <div data-decision-actions="">
                <button
                  type="button"
                  data-primary=""
                  disabled={!text.trim()}
                  onClick={() => prepare(text)}
                >
                  Review reply
                </button>
              </div>
            </>
          )}
          {panel?.type === "confirm" && (
            <>
              <p>{threadLabel ? `Send to ${threadLabel}?` : "Send to owning thread?"}</p>
              <p data-decision-draft="">{panel.text}</p>
              {mayRepeat && <p role="alert">Your earlier reply may already have arrived.</p>}
              <div data-decision-actions="">
                <button
                  type="button"
                  data-primary=""
                  disabled={sending || !canSend}
                  onClick={() => void confirm(panel)}
                >
                  {sending ? "Sending…" : "Confirm and send"}
                </button>
              </div>
            </>
          )}
          {panel?.type === "dismiss" && (
            <>
              <fieldset>
                <legend>Dismiss reason</legend>
                {dismissReasons.map((value) => (
                  <label key={value} data-decision-reason="">
                    <input
                      type="radio"
                      name={panelId + "-reason"}
                      checked={reason === value}
                      onChange={() => setReason(value)}
                    />
                    {dismissReasonLabels[value]}
                  </label>
                ))}
              </fieldset>
              <label>
                Note (optional)
                <textarea
                  value={note}
                  maxLength={1_024}
                  rows={2}
                  onChange={(event) => setNote(event.target.value)}
                />
              </label>
              <div data-decision-actions="">
                <button
                  type="button"
                  data-primary=""
                  disabled={!reason}
                  onClick={() => reason && apply(() => actions.dismiss(card, reason, note))}
                >
                  Dismiss decision
                </button>
              </div>
            </>
          )}
          {panel?.type === "snooze" && (
            <div data-decision-actions="" role="group" aria-label="Snooze for">
              {snoozeOptions.map(({ label, delay }) => (
                <button
                  type="button"
                  key={delay}
                  onClick={() => apply(() => actions.snooze(card, Date.now() + delay))}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {panel?.type === "handled" && (
            <div data-decision-actions="">
              <button
                type="button"
                data-primary=""
                onClick={() => apply(() => actions.markHandled(card))}
              >
                Confirm handled
              </button>
            </div>
          )}
          {panel && (
            <button type="button" disabled={sending} onClick={() => switchPanel(null)}>
              Cancel
            </button>
          )}
          {replying && unsent && (
            <button type="button" disabled={sending} onClick={discard}>
              Discard reply
            </button>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      </div>
    </>
  );
}
