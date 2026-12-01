"use client";

// The confirmation step for irreversible actions (task 9, addition 1): it says exactly what will happen
// and that it can't be undone, and nothing is sent until the user confirms.
import { useFocusOnMount } from "../focus";
import { ActionStatus, type ActionState } from "../useAction";

export interface ConfirmPanelProps {
  readonly title: string;
  /** Exactly what will happen, one consequence per line. */
  readonly consequences: readonly string[];
  readonly confirmLabel: string;
  readonly action: ActionState;
  readonly onConfirm: () => void;
  readonly onBack: () => void;
}

export function ConfirmPanel({ title, consequences, confirmLabel, action, onConfirm, onBack }: ConfirmPanelProps) {
  const panel = useFocusOnMount<HTMLDivElement>();
  return (
    <div className="notice warn stack-tight" role="group" aria-label={title} ref={panel} tabIndex={-1}>
      <strong>{title}</strong>
      <ul className="plain-list">
        {consequences.map((line) => (
          <li key={line}>{line}</li>
        ))}
        <li>
          <strong>This cannot be undone.</strong>
        </li>
      </ul>
      <div className="row">
        <button type="button" className="btn ghost small" onClick={onBack} disabled={action.busy}>
          Go back
        </button>
        <button type="button" className="btn warn small" onClick={onConfirm} disabled={action.busy}>
          {confirmLabel}
        </button>
      </div>
      <ActionStatus action={action} />
    </div>
  );
}
