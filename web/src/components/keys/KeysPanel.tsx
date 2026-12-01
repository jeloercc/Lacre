"use client";

// The unlocked Keys screen: the account's keys, then the steps in order (generate, save and check the
// backup, register on-chain), and restoring from a backup file. Registration is enabled only after the
// re-import check passed (vault.canRegister), and every transaction goes through the guarded wallet.
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { Address, Hex } from "viem";
import { backupFileName, generateKeys, keysForScope, keysStep, reconcileRestoredKeys, registerKey } from "@/lib/keys/flow";
import { appNetwork, appRpc } from "@/lib/network";
import { BACKUP_MAX_BYTES, checkBackup, exportBackup, importBackup, type BackupScope } from "@/lib/vault/backup";
import { VaultError } from "@/lib/vault/errors";
import { generateBackupPassword } from "@/lib/vault/password";
import type { KeyInfo } from "@/lib/vault/vault";
import { sendLegacyTransaction } from "@/lib/wallet/guarded";
import { useFocusOnMount } from "../focus";
import { useVault } from "../VaultProvider";
import { useWallet } from "../WalletProvider";
import { ActionStatus, useAction } from "../useAction";

const ARGON_WORKING = "Encrypting the backup with your password. This takes a few seconds…";
const KEY_LABEL: Readonly<Record<KeyInfo["algorithm"], string>> = {
  "x-wing": "Encryption key (X-Wing): opens invoices sent to you",
  "ml-dsa-65": "Signing key (ML-DSA-65): signs invoices you send",
};

/** Saves `text` as a file. The object URL is revoked right after the click (design, review item 6). */
function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Reads the chosen backup file and the password, then clears the form. The size is checked before reading. */
async function takeBackupForm(form: HTMLFormElement): Promise<{ text: string; password: string }> {
  const data = new FormData(form);
  const file = data.get("file");
  const password = String(data.get("password") ?? "");
  form.reset();
  if (!(file instanceof File) || file.size === 0 || file.size > BACKUP_MAX_BYTES) throw new VaultError("BACKUP_INVALID");
  return { text: await file.text(), password };
}

function KeyTable({ keys }: { keys: readonly KeyInfo[] }) {
  return (
    <div className="table-wrap">
      <table className="data">
        <caption className="sr-only">Your keys on this network</caption>
        <thead>
          <tr>
            <th scope="col">Key</th>
            <th scope="col">On-chain</th>
            <th scope="col">Fingerprint</th>
          </tr>
        </thead>
        <tbody>
          {keys.map((key) => (
            <tr key={key.id}>
              <td>{KEY_LABEL[key.algorithm]}</td>
              <td>{key.keyVersion === 0 ? (key.backupVerified ? "Ready to register" : "Not registered") : `Version ${key.keyVersion}`}</td>
              <td className="mono">{`${key.publicKeyHash.slice(0, 10)}…${key.publicKeyHash.slice(-6)}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * The generated backup password (the default): kept in a ref and written straight into the page, never in
 * React state or props, and cleared when the step unmounts. The user types it again to check the backup.
 */
function useGeneratedPassword() {
  const value = useRef("");
  const shown = useRef<HTMLElement | null>(null);
  const regenerate = () => {
    value.current = generateBackupPassword();
    if (shown.current) shown.current.textContent = value.current;
  };
  useEffect(() => {
    regenerate();
    return () => {
      value.current = "";
      if (shown.current) shown.current.textContent = "";
    };
  }, []);
  return { value, shown, regenerate };
}

function BackupStep({ scope }: { scope: BackupScope }) {
  const { vault, refresh } = useVault();
  const save = useAction();
  const check = useAction();
  const [custom, setCustom] = useState(false);
  const generated = useGeneratedPassword();
  const heading = useFocusOnMount<HTMLHeadingElement>();

  const saveWith = (password: string) =>
    save.run(async (setWorking) => {
      if (!vault) return;
      const text = await exportBackup(vault, scope, password, { onWorking: () => setWorking(ARGON_WORKING) });
      download(backupFileName(scope.account, new Date()), text);
      return "Backup saved. Now select that file below and type its password to check it.";
    });

  const onSaveCustom = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const password = String(data.get("password") ?? "");
    const confirm = String(data.get("confirm") ?? "");
    event.currentTarget.reset();
    if (password !== confirm) {
      void save.run(async () => {
        throw new VaultError("PASSWORD_MISMATCH");
      });
      return;
    }
    void saveWith(password);
  };

  const onCheck = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    void check.run(async (setWorking) => {
      if (!vault) return;
      const { text, password } = await takeBackupForm(form);
      await checkBackup(vault, text, password, scope, { onWorking: () => setWorking("Checking the backup…") });
      await refresh();
      return "The backup opens and holds these keys. You can register them now.";
    });
  };

  return (
    <section className="card stack" aria-labelledby="backup-step">
      <div>
        <h2 id="backup-step" ref={heading} tabIndex={-1}>
          2. Save your backup, then check it
        </h2>
        <p className="sub">
          The backup file is the only way to recover these keys or move them to another device. It is encrypted with a password and
          holds no readable secret.
        </p>
      </div>
      {!custom ? (
        <div className="stack-tight">
          <p className="field-label">Your backup password (generated, 120 random bits)</p>
          <p className="generated-password mono" ref={(el) => { generated.shown.current = el; if (el) el.textContent = generated.value.current; }} />
          <p className="fine">
            Write it down or store it in a password manager now. You will type it in the next step to check the backup, and you need it
            to restore your keys.
          </p>
          <div className="row">
            <button type="button" className="btn secondary" onClick={() => void saveWith(generated.value.current)} disabled={save.busy}>
              Save backup file
            </button>
            <button type="button" className="btn ghost small" onClick={generated.regenerate} disabled={save.busy}>
              Generate another
            </button>
            <button type="button" className="btn ghost small" onClick={() => setCustom(true)} disabled={save.busy}>
              Use my own password instead
            </button>
          </div>
          <ActionStatus action={save} />
        </div>
      ) : (
        <form className="stack-tight" onSubmit={onSaveCustom}>
          <label className="field-label">
            Backup password (at least 15 characters)
            <input className="field" name="password" type="password" autoComplete="new-password" required {...save.fieldProps} />
          </label>
          <label className="field-label">
            Repeat the backup password
            <input className="field" name="confirm" type="password" autoComplete="new-password" required {...save.fieldProps} />
          </label>
          <div className="row">
            <button type="submit" className="btn secondary" disabled={save.busy}>
              Save backup file
            </button>
            <button type="button" className="btn ghost small" onClick={() => setCustom(false)} disabled={save.busy}>
              Use a generated password
            </button>
          </div>
          <ActionStatus action={save} />
        </form>
      )}
      <form className="stack-tight" onSubmit={onCheck}>
        <label className="field-label">
          Select the backup file you saved
          <input className="field" name="file" type="file" accept="application/json,.json" required {...check.fieldProps} />
        </label>
        <label className="field-label">
          Password of that backup
          <input className="field" name="password" type="password" autoComplete="off" required {...check.fieldProps} />
        </label>
        <button type="submit" className="btn" disabled={check.busy}>
          Check backup
        </button>
        <ActionStatus action={check} />
      </form>
    </section>
  );
}

function RegisterStep({ pending, lacre }: { pending: readonly KeyInfo[]; lacre: Address }) {
  const { vault, refresh } = useVault();
  const wallet = useWallet();
  const action = useAction();
  const heading = useFocusOnMount<HTMLHeadingElement>();
  const reasonId = useId();

  const onRegister = () =>
    action.run(async (setWorking) => {
      const session = wallet.session();
      if (!vault || !session) return;
      for (const key of pending) {
        const label = key.algorithm === "x-wing" ? "encryption key" : "signing key";
        setWorking(`Confirm the ${label} registration in your wallet…`);
        await registerKey({
          vault,
          lacre,
          rpc: appRpc,
          sender: session.account,
          key,
          send: (tx) =>
            sendLegacyTransaction(session, tx, {
              onSubmitted: (hash: Hex) => setWorking(`Registering the ${label}: waiting for the network (${hash.slice(0, 10)}…).`),
            }),
        });
      }
      await refresh();
      return "Your keys are registered. Others can now send you encrypted invoices.";
    });

  return (
    <section className="card stack" aria-labelledby="register-step">
      <div>
        <h2 id="register-step" ref={heading} tabIndex={-1}>
          3. Register on-chain
        </h2>
        <p className="notice good" role="status">
          Backup checked: your backup file opens with its password and holds these keys.
        </p>
        <p className="sub">
          Publishes your public keys to the Lacre registry from your connected account: one transaction per key. Your wallet asks you
          to confirm each.
        </p>
      </div>
      {!wallet.onAppChain && (
        <p className="form-error" id={reasonId}>
          Switch your wallet to {appNetwork.chain.name} first.
        </p>
      )}
      <button
        type="button"
        className="btn"
        onClick={onRegister}
        disabled={action.busy || !wallet.onAppChain}
        aria-describedby={wallet.onAppChain ? undefined : reasonId}
      >
        Register {pending.length === 1 ? "1 key" : `${pending.length} keys`}
      </button>
      <ActionStatus action={action} />
    </section>
  );
}

function RestoreBackup({ scope, lacre }: { scope: BackupScope; lacre: Address }) {
  const { vault, refresh } = useVault();
  const action = useAction();

  const onRestore = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    void action.run(async (setWorking) => {
      if (!vault) return;
      const { text, password } = await takeBackupForm(form);
      const { added, skipped } = await importBackup(vault, text, password, { onWorking: () => setWorking("Opening the backup…") });
      await reconcileRestoredKeys(vault, appRpc, lacre, scope);
      await refresh();
      return `Restored ${added.length} key${added.length === 1 ? "" : "s"}${skipped.length ? `, ${skipped.length} already here` : ""}.`;
    });
  };

  return (
    <details className="card">
      <summary>Restore keys from a backup file</summary>
      <form className="stack-tight restore-form" onSubmit={onRestore}>
        <label className="field-label">
          Backup file
          <input className="field" name="file" type="file" accept="application/json,.json" required {...action.fieldProps} />
        </label>
        <label className="field-label">
          Backup password
          <input className="field" name="password" type="password" autoComplete="off" required {...action.fieldProps} />
        </label>
        <button type="submit" className="btn secondary" disabled={action.busy}>
          Restore
        </button>
        <ActionStatus action={action} />
      </form>
    </details>
  );
}

/** A step heading that takes focus when the step appears after an action (A3). */
function StepHeading({ id, children }: { id: string; children: string }) {
  const heading = useFocusOnMount<HTMLHeadingElement>();
  return (
    <h2 id={id} ref={heading} tabIndex={-1}>
      {children}
    </h2>
  );
}

export function KeysPanel({ account, lacre }: { account: Address; lacre: Address }) {
  const { vault, keys, refresh, lock } = useVault();
  const generate = useAction();
  const scope: BackupScope = { chainId: BigInt(appNetwork.chain.id), contract: lacre, account };
  const mine = keysForScope(keys, scope);
  const step = keysStep(mine);
  const pending = mine.filter((k) => k.keyVersion === 0);

  const onGenerate = () =>
    generate.run(async (setWorking) => {
      if (!vault) return;
      setWorking("Creating your keys in this browser…");
      await generateKeys(vault, scope);
      await refresh();
    });

  return (
    <div className="stack">
      <div className="row-between">
        <p className="fine">Your keys are unlocked.</p>
        <button type="button" className="btn ghost small" onClick={lock}>
          Lock now
        </button>
      </div>
      {mine.length > 0 && <KeyTable keys={mine} />}
      {step === "generate" && (
        <section className="card stack" aria-labelledby="generate-step">
          <div>
            <StepHeading id="generate-step">1. Create your keys</StepHeading>
            <p className="sub">An encryption key and a signing key, made in this browser for {`${account.slice(0, 6)}…${account.slice(-4)}`}.</p>
          </div>
          <button type="button" className="btn" onClick={onGenerate} disabled={generate.busy}>
            Create keys
          </button>
          <ActionStatus action={generate} />
        </section>
      )}
      {step === "backup" && <BackupStep scope={scope} />}
      {step === "register" && <RegisterStep pending={pending} lacre={lacre} />}
      {step === "done" && (
        <p className="notice good" role="status">
          Your keys are registered on {appNetwork.chain.name}.
        </p>
      )}
      <RestoreBackup scope={scope} lacre={lacre} />
    </div>
  );
}
