"use client";

// One action at a time, with plain-language states: idle, working (with a message), done or failed.
// Error text comes only from the app's own error classes and WalletError (fixed messages) or a generic fallback, so
// nothing secret or wallet-supplied reaches the screen.
import { useCallback, useState } from "react";
import { ControlError } from "@/lib/control/errors";
import { MerchantError } from "@/lib/invoice/merchant";
import { PayError } from "@/lib/invoice/pay";
import { InvoiceTextError } from "@/lib/invoice/text";
import { VaultError } from "@/lib/vault/errors";
import { walletErrorMessage } from "./WalletProvider";

export interface ActionState {
  readonly busy: boolean;
  readonly working: string | undefined;
  readonly error: string | undefined;
  readonly done: string | undefined;
}

export interface Action extends ActionState {
  run(task: (setWorking: (message: string) => void) => Promise<string | void>): Promise<void>;
  reset(): void;
}

export function errorMessage(error: unknown): string {
  if (error instanceof VaultError || error instanceof ControlError || error instanceof MerchantError || error instanceof PayError || error instanceof InvoiceTextError) return error.message;
  return walletErrorMessage(error);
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
  return { ...state, run, reset };
}

/** The status line under a form: working (polite live region), error (alert) or done. */
export function ActionStatus({ action }: { action: ActionState }) {
  return (
    <>
      <p className="fine" role="status" aria-live="polite">
        {action.working ?? action.done ?? ""}
      </p>
      {action.error && (
        <p className="form-error" role="alert">
          {action.error}
        </p>
      )}
    </>
  );
}
