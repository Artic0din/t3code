import { msg, T, useGT, useMessages } from "gt-react";
import { BellIcon, CheckIcon, CircleSlashIcon, MessageSquareIcon, ReplyIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { randomUUID } from "../../lib/utils";

import {
  decisionAnchor,
  decisionKey,
  dismissReasons,
  type DecisionCardView,
  type DecisionHandoff,
  type DismissReason,
  type OpenDecisionCard,
} from "./model";
import type { DecisionQueueActions } from "./useDecisionQueue";

import "./decisionCard.css";

const reasonLabels = {
  "already-handled": msg("Already handled"),
  "stale-suggestion": msg("Stale suggestion"),
  "not-relevant": msg("Not relevant"),
  "wrong-context": msg("Wrong context"),
} satisfies Record<DismissReason, string>;
const kindLabels = {
  decision: msg("Decision"),
  review: msg("Ready to review"),
  "follow-up": msg("Follow-up"),
  draft: msg("Draft"),
  "personal-action": msg("Personal action"),
};
const snoozeOptions = [
  { label: msg("1 hour"), delay: 3_600_000 },
  { label: msg("4 hours"), delay: 14_400_000 },
  { label: msg("1 day"), delay: 86_400_000 },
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
  | { readonly type: "confirm"; readonly request: DecisionHandoff; readonly revision: string }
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

function revision(card: OpenDecisionCard) {
  return JSON.stringify([decisionKey(card.candidate), card.candidate.updatedAt]);
}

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
  const gt = useGT();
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
        <div data-decision-receipt="" role="status">
          <CheckIcon aria-hidden />
          <span>
            {threadLabel ? gt`Sent to ${{ threadLabel }}` : <T>Sent to thread</T>}
            {actions.unsavedReceipts.has(card.receipt.eventId) && (
              <>
                {" · "}
                <T>Receipt couldn’t be saved.</T>
              </>
            )}
          </span>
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
  const gt = useGT();
  const m = useMessages();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const [reason, setReason] = useState<DismissReason>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const panelId = useId();
  const panelNode = useRef<HTMLDivElement>(null);
  const panelTrigger = useRef<HTMLElement | null>(null);
  const sendingRef = useRef(false);
  const { candidate } = card;
  const isPersonal = candidate.owner === "personal";
  const options = keyOptions(candidate.options ?? []);
  const snoozeLabel = gt`Snooze`;
  const dismissLabel = gt`Dismiss`;
  const handledLabel = gt`Mark handled`;

  const panelType = panel?.type;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus to the visible panel after it commits
  useEffect(() => {
    if (panelType) panelNode.current?.focus();
  }, [panelType]);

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
    const trimmed = instruction.trim();
    if (!trimmed) return;
    switchPanel({
      type: "confirm",
      request: {
        scope: card.scope,
        cardId: card.key,
        clientRequestId: randomUUID(),
        text: trimmed,
      },
      revision: revision(card),
    });
  }

  function apply(action: () => void) {
    try {
      action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : gt`Couldn’t update this decision.`);
    }
  }

  async function confirm(confirmation: Extract<Panel, { type: "confirm" }>) {
    if (sendingRef.current || !canSend) return;
    if (confirmation.revision !== revision(card)) {
      setError(gt`This decision changed. Review the latest details before sending a reply.`);
      return;
    }
    sendingRef.current = true;
    setSending(true);
    setError("");
    try {
      await actions.send(card, confirmation.request);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : gt`Couldn’t send the reply.`);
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
          {isPersonal && (
            <SharedTooltipTrigger
              label={handledLabel}
              render={
                <button
                  type="button"
                  aria-label={handledLabel}
                  aria-controls={panelId}
                  aria-expanded={panelType === "handled"}
                  onClick={() => switchPanel({ type: "handled" })}
                >
                  <CheckIcon aria-hidden />
                </button>
              }
            />
          )}
        </div>
      </header>
      <div data-decision-body="">
        <p data-decision-context="">
          {projectLabel && (
            <>
              <strong>{projectLabel}</strong>
              <span aria-hidden> › </span>
            </>
          )}
          {m(kindLabels[candidate.kind])}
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
                  {options.length ? gt`Other…` : gt`Reply`}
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
                <T>Reply</T>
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
                  <T>Review reply</T>
                </button>
              </div>
            </>
          )}
          {panel?.type === "confirm" && (
            <>
              <p>{threadLabel ? gt`Send to ${{ threadLabel }}?` : <T>Send to owning thread?</T>}</p>
              <p data-decision-draft="">{panel.request.text}</p>
              <div data-decision-actions="">
                <button
                  type="button"
                  data-primary=""
                  disabled={sending || !canSend}
                  onClick={() => void confirm(panel)}
                >
                  {sending ? gt`Sending…` : gt`Confirm and send`}
                </button>
              </div>
            </>
          )}
          {panel?.type === "dismiss" && (
            <>
              <fieldset>
                <legend>
                  <T>Dismiss reason</T>
                </legend>
                {dismissReasons.map((value) => (
                  <label key={value} data-decision-reason="">
                    <input
                      type="radio"
                      name={panelId + "-reason"}
                      checked={reason === value}
                      onChange={() => setReason(value)}
                    />
                    {m(reasonLabels[value])}
                  </label>
                ))}
              </fieldset>
              <label>
                <T>Note (optional)</T>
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
                  <T>Dismiss decision</T>
                </button>
              </div>
            </>
          )}
          {panel?.type === "snooze" && (
            <div data-decision-actions="" role="group" aria-label={gt`Snooze for`}>
              {snoozeOptions.map(({ label, delay }) => (
                <button
                  type="button"
                  key={delay}
                  onClick={() => apply(() => actions.snooze(card, Date.now() + delay))}
                >
                  {m(label)}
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
                <T>Confirm handled</T>
              </button>
            </div>
          )}
          {panel && (
            <button type="button" disabled={sending} onClick={() => switchPanel(null)}>
              <T>Cancel</T>
            </button>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      </div>
    </>
  );
}
