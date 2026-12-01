"use client";

// Create the vault (passkey with PRF, or a password) and unlock it. Passwords are read from the form on
// submit and the form is cleared after every attempt: they never sit in React state.
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { getPasskeyAssertion, setupPasskey } from "@/lib/vault/passkey";
import { VaultError } from "@/lib/vault/errors";
import { useVault } from "../VaultProvider";
import { ActionStatus, useAction } from "../useAction";

const ARGON_WORKING = "Protecting your keys with your password. This takes a few seconds…";
const PASSKEY_NOTE =
  "A passkey only works on this website's address. To use your keys on another device or address, restore the backup file you save next.";

/** Reads and clears the form's password fields. */
function takePasswords(form: HTMLFormElement): { password: string; confirm: string | undefined } {
  const data = new FormData(form);
  const password = String(data.get("password") ?? "");
  const confirm = data.has("confirm") ? String(data.get("confirm") ?? "") : undefined;
  form.reset();
  return { password, confirm };
}

export function CreateVault({ label }: { label: string }) {
  const { vault, refresh } = useVault();
  const passkey = useAction();
  const password = useAction();
  const [showPassword, setShowPassword] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  const mismatchId = useId();
  const confirmField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (mismatch) confirmField.current?.focus();
  }, [mismatch]);
  const busy = passkey.busy || password.busy;

  const createWithPasskey = () =>
    passkey.run(async (setWorking) => {
      if (!vault) return;
      setWorking("Follow your device's passkey prompts…");
      const setup = await setupPasskey(label);
      if (!setup) {
        setShowPassword(true);
        throw new VaultError("PRF_UNAVAILABLE");
      }
      await vault.createWithPasskey(setup);
      await navigator.storage?.persist?.();
      await refresh();
    });

  const createWithPassword = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { password: pw, confirm } = takePasswords(event.currentTarget);
    setMismatch(pw !== confirm);
    if (pw !== confirm) return;
    void password.run(async (setWorking) => {
      if (!vault) return;
      await vault.createWithPassword(pw, { onWorking: () => setWorking(ARGON_WORKING) });
      await navigator.storage?.persist?.();
      await refresh();
    });
  };

  return (
    <section className="card stack" aria-labelledby="create-vault">
      <div>
        <h2 id="create-vault">Protect your keys</h2>
        <p className="sub">Your secret keys are created in this browser and stored only encrypted. Choose how to unlock them.</p>
      </div>
      <div className="stack-tight">
        <button type="button" className="btn" onClick={createWithPasskey} disabled={busy}>
          Use a passkey (recommended)
        </button>
        <p className="fine">{PASSKEY_NOTE}</p>
        <ActionStatus action={passkey} />
      </div>
      {!showPassword ? (
        <button type="button" className="btn ghost small" onClick={() => setShowPassword(true)} disabled={busy}>
          Use a password instead
        </button>
      ) : (
        <form className="stack-tight" onSubmit={createWithPassword}>
          <label className="field-label">
            Password (at least 15 characters)
            <input className="field" name="password" type="password" autoComplete="new-password" required {...password.fieldProps} />
          </label>
          <label className="field-label">
            Repeat the password
            <input
              className="field"
              name="confirm"
              ref={confirmField}
              type="password"
              autoComplete="new-password"
              required
              {...(mismatch ? { "aria-invalid": true as const, "aria-describedby": mismatchId } : password.fieldProps)}
            />
          </label>
          <button type="submit" className="btn secondary" disabled={busy}>
            Protect with this password
          </button>
          {mismatch && (
            <p className="form-error" role="alert" id={mismatchId}>
              The two passwords don&apos;t match.
            </p>
          )}
          <ActionStatus action={password} />
        </form>
      )}
    </section>
  );
}

export function UnlockVault() {
  const { vault, method, refresh } = useVault();
  const action = useAction();

  const unlockWithPasskey = () =>
    action.run(async (setWorking) => {
      if (!vault) return;
      const credentialId = await vault.passkeyCredentialId();
      if (!credentialId) throw new VaultError("WRONG_METHOD");
      setWorking("Follow your device's passkey prompt…");
      const assertion = await getPasskeyAssertion(credentialId);
      if (!assertion) throw new VaultError("PRF_UNAVAILABLE");
      await vault.unlockWithPasskey(assertion);
      await refresh();
    });

  const unlockWithPassword = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { password } = takePasswords(event.currentTarget);
    void action.run(async (setWorking) => {
      if (!vault) return;
      await vault.unlockWithPassword(password, { onWorking: () => setWorking("Checking your password…") });
      await refresh();
    });
  };

  return (
    <section className="card stack" aria-labelledby="unlock-vault">
      <div>
        <h2 id="unlock-vault">Unlock your keys</h2>
        <p className="sub">They lock again after 5 minutes without activity, when you leave the page, or when your wallet changes account or network.</p>
      </div>
      {method === "passkey" ? (
        <button type="button" className="btn" onClick={unlockWithPasskey} disabled={action.busy}>
          Unlock with your passkey
        </button>
      ) : (
        <form className="stack-tight" onSubmit={unlockWithPassword}>
          <label className="field-label">
            Password
            <input className="field" name="password" type="password" autoComplete="current-password" required {...action.fieldProps} />
          </label>
          <button type="submit" className="btn" disabled={action.busy}>
            Unlock
          </button>
        </form>
      )}
      <ActionStatus action={action} />
    </section>
  );
}
