// Accessibility checks that don't need a browser (task 10, A1 and A4); the rest is in the Playwright run.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { WalletError } from "../src/lib/wallet/guarded.ts";
import { VaultError } from "../src/lib/vault/errors.ts";
import { errorMessage } from "../src/lib/messages.ts";

const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
const token = (name) => {
  const match = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css);
  assert.ok(match, `--${name} is defined`);
  return match[1];
};

/** WCAG 2.x relative luminance and contrast ratio. */
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test("A1: every text colour token reaches 4.5:1 on every background it is used on", () => {
  const backgrounds = ["bg", "bg-bar", "surface", "surface-2", "surface-info", "warn-bg", "bad-bg", "good-bg"];
  for (const text of ["text", "text-2", "text-muted", "text-faint", "link", "bad", "good", "warn", "accent-text"]) {
    for (const background of backgrounds) {
      const ratio = contrast(token(text), token(background));
      assert.ok(ratio >= 4.5, `--${text} on --${background}: ${ratio.toFixed(2)}:1`);
    }
  }
});

test("A4: passkey failures are described as passkey problems, not wallet errors", () => {
  const notAllowed = new DOMException("The operation either timed out or was not allowed.", "NotAllowedError");
  assert.match(errorMessage(notAllowed), /passkey/i);
  assert.doesNotMatch(errorMessage(notAllowed), /wallet/i);
  assert.match(errorMessage(new DOMException("x", "SecurityError")), /passkey/i);
  assert.match(errorMessage(new DOMException("x", "AbortError")), /passkey/i);
});

test("the app's own errors keep their fixed messages; wallet errors and anything else get plain ones", () => {
  assert.equal(errorMessage(new VaultError("LOCKED")), new VaultError("LOCKED").message);
  assert.equal(errorMessage(new WalletError("NO_ACCOUNT", "Connect your wallet first.")), "Connect your wallet first.");
  assert.equal(errorMessage({ code: 4001, message: "User rejected" }), "You declined the request in your wallet.");
  assert.equal(errorMessage({ code: -32603, message: "internal" }), "Your wallet returned an error. Try again.");
  assert.equal(errorMessage(new Error("secret detail from somewhere")), "Something went wrong. Try again.");
});
