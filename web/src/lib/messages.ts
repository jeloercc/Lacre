// What the screens say when something fails. Only the app's own errors (fixed, plain-language messages)
// are shown as they are; wallet (EIP-1193) and passkey (WebAuthn DOMException) failures get plain
// wording of their own; anything else gets a neutral message. Texts from wallets, the RPC or the browser
// are never shown, so nothing untrusted or secret reaches the screen this way.
import { ControlError } from "./control/errors.ts";
import { MerchantError } from "./invoice/merchant.ts";
import { PayError } from "./invoice/pay.ts";
import { InvoiceTextError } from "./invoice/text.ts";
import { VaultError } from "./vault/errors.ts";
import { WalletError } from "./wallet/guarded.ts";

const USER_REJECTED = 4001;

const PASSKEY_MESSAGES: Readonly<Record<string, string>> = {
  NotAllowedError: "The passkey request was cancelled, timed out or not allowed. Try again.",
  AbortError: "The passkey request was cancelled. Try again.",
  SecurityError: "Passkeys can't be used on this page's address.",
  InvalidStateError: "This passkey can't be used for this. Try again, or use a password instead.",
  NotSupportedError: "This browser or device doesn't support the passkey features Lacre needs. Use a password instead.",
};

export function errorMessage(error: unknown): string {
  if (
    error instanceof VaultError ||
    error instanceof ControlError ||
    error instanceof MerchantError ||
    error instanceof PayError ||
    error instanceof InvoiceTextError ||
    error instanceof WalletError
  ) {
    return error.message;
  }
  if (typeof DOMException !== "undefined" && error instanceof DOMException) {
    return PASSKEY_MESSAGES[error.name] ?? "Your device couldn't complete the passkey request. Try again.";
  }
  if (typeof error === "object" && error !== null && typeof (error as { code?: unknown }).code === "number") {
    return (error as { code: number }).code === USER_REJECTED
      ? "You declined the request in your wallet."
      : "Your wallet returned an error. Try again.";
  }
  return "Something went wrong. Try again.";
}
