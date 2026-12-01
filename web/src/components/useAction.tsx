"use client";

// One action at a time, with plain-language states: idle, working (with a message), done or failed.
// Error text comes only from the app's own error classes and WalletError (fixed messages) or a generic fallback, so
// nothing secret or wallet-supplied reaches the screen.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { errorMessage } from "@/lib/messages";

export { errorMessage } from "@/lib/messages";

export interface ActionState {
  readonly busy: boolean;
  readonly working: string | undefined;
  readonly error: string | undefined;
  readonly done: string | undefined;
}

/** Spread on the inputs an action's error is about: marks them invalid and links them to the error (A2). */
export interface FieldErrorProps {
  readonly "aria-invalid"?: true;
  readonly "aria-describedby"?: string;
}

export interface Action extends ActionState {
  /** The id of the error message, for aria-describedby. */
  readonly errorId: string;
  readonly fieldProps: FieldErrorProps;
  run(task: (setWorking: (message: string) => void) => Promise<string | void>): Promise<void>;
  reset(): void;
}


const IDLE: ActionState = { busy: false, working: undefined, error: undefined, done: undefined };

export function useAction(): Action {
  const [state, setState] = useState<ActionState>(IDLE);

  const run = useCallback(async (task: (setWorking: (message: string) => void) => Promise<string | void>) => {
    setState({ ...IDLE, busy: true });
    try {
      const done = await task((working) => setState((s) => ({ ...s, working })));
      setState({ ...IDLE, done: done ?? undefined });
    } catch (caught: unknown) {
      setState({ ...IDLE, error: errorMessage(caught) });
    }
  }, []);

  const reset = useCallback(() => setState(IDLE), []);
  const errorId = useId();
  const fieldProps: FieldErrorProps = state.error ? { "aria-invalid": true, "aria-describedby": errorId } : {};
  return { ...state, run, reset, errorId, fieldProps };
}

/**
 * The status line under a form: working or done (polite live region) and the error (alert, with the id
 * the invalid fields point to). When an error appears, focus moves to the first invalid field of the
 * enclosing form or section, or to the error itself (A2).
 */
export function ActionStatus({ action }: { action: ActionState & { readonly errorId?: string } }) {
  const alert = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const message = alert.current;
    if (!action.error || !message) return;
    const scope = message.closest("form, section, [role='group']");
    const field = scope?.querySelector<HTMLElement>('[aria-invalid="true"]');
    (field ?? message).focus();
  }, [action.error]);
  return (
    <>
      <p className="fine" role="status" aria-live="polite">
        {action.working ?? action.done ?? ""}
      </p>
      {action.error && (
        <p className="form-error" role="alert" id={action.errorId} ref={alert} tabIndex={-1}>
          {action.error}
        </p>
      )}
    </>
  );
}
