"use client";

// Key versions (task 9): revoke one with the confirmation step and how many open invoices it blocks
// (addition 1, counted from a full scan on our RPC); rotate only through the Keys page's backup check
// (addition 2); delete old signing secrets from this browser on request.
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { Address } from "viem";
import { deleteOldSigningKeys, readKeyVersions, revocationImpact, revokeKeyVersion, startRotation, type KeyVersionInfo } from "@/lib/control/keys";
import { keysForScope } from "@/lib/keys/flow";
import { appNetwork, appRpc } from "@/lib/network";
import type { KeyAlgorithm } from "@/lib/vault/format";
import { ActionStatus, useAction } from "../useAction";
import { useVault } from "../VaultProvider";
import { ConfirmPanel } from "./ConfirmPanel";
import { useGuardedSend, type Receipts } from "./useReceipts";

const NAMES: Readonly<Record<KeyAlgorithm, string>> = { "x-wing": "Encryption key (X-Wing)", "ml-dsa-65": "Signing key (ML-DSA-65)" };

interface Pending {
  readonly algorithm: KeyAlgorithm;
  readonly key: KeyVersionInfo;
  readonly consequences: readonly string[];
}

function consequencesFor(algorithm: KeyAlgorithm, key: KeyVersionInfo, blocked: number, complete: boolean): string[] {
  const lines =
    algorithm === "ml-dsa-65"
      ? [
          complete
            ? `${blocked} open invoice${blocked === 1 ? "" : "s"} you signed with version ${key.version} can no longer be paid.`
            : `Open invoices you signed with version ${key.version} can no longer be paid. The scan was stopped, so their number is not known.`,
        ]
      : ["No existing invoice is blocked: invoices already sent to you stay readable and payable."];
  if (key.active) {
    lines.push(
      algorithm === "ml-dsa-65"
        ? "You can't create new invoices until you register a new signing key."
        : "Nobody can send you new invoices until you register a new encryption key.",
    );
  }
  lines.push("Your wallet asks you to send one transaction.");
  return lines;
}

export function KeysSection({ receipts, account, lacre }: { receipts: Receipts; account: Address; lacre: Address }) {
  const { vault, status, keys, refresh } = useVault();
  const [versions, setVersions] = useState<Record<KeyAlgorithm, readonly KeyVersionInfo[]>>();
  const [pending, setPending] = useState<Pending>();
  const [deleting, setDeleting] = useState(false);
  const prepare = useAction();
  const revoke = useAction();
  const rotate = useAction();
  const remove = useAction();
  const send = useGuardedSend();
  const scope = { chainId: BigInt(appNetwork.chain.id), contract: lacre, account };

  const reload = useCallback(async () => {
    const [xwing, mldsa] = await Promise.all([
      readKeyVersions(appRpc, lacre, account, "x-wing"),
      readKeyVersions(appRpc, lacre, account, "ml-dsa-65"),
    ]);
    setVersions({ "x-wing": xwing, "ml-dsa-65": mldsa });
  }, [account, lacre]);

  useEffect(() => {
    reload().catch(() => setVersions(undefined));
  }, [reload]);

  const onRevokeClick = (algorithm: KeyAlgorithm, key: KeyVersionInfo) =>
    prepare.run(async (setWorking) => {
      setWorking("Counting your open invoices on the network…");
      const { rows, complete } = await receipts.load();
      const { blockedOpenInvoices } = revocationImpact(rows, { algorithm, version: key.version, active: key.active });
      setPending({ algorithm, key, consequences: consequencesFor(algorithm, key, blockedOpenInvoices, complete) });
    });

  const onRevoke = () =>
    revoke.run(async (setWorking) => {
      if (!pending) return;
      await revokeKeyVersion({ send: send(setWorking), rpc: appRpc, lacre, account, algorithm: pending.algorithm, version: pending.key.version });
      setPending(undefined);
      await reload();
    });

  const onRotate = (algorithm: KeyAlgorithm) =>
    rotate.run(async (setWorking) => {
      if (!vault) return;
      setWorking("Creating the new key in this browser…");
      await startRotation(vault, scope, algorithm);
      await refresh();
      return "New key created. Save a new backup and check it on the Keys page, then register the new key there.";
    });

  const activeSigning = versions?.["ml-dsa-65"].find((v) => v.active && !v.revoked)?.version;
  const oldSigning = activeSigning
    ? keysForScope(keys, scope).filter((k) => k.algorithm === "ml-dsa-65" && k.keyVersion > 0 && k.keyVersion !== activeSigning).length
    : 0;

  const onDelete = () =>
    remove.run(async () => {
      if (!vault || !activeSigning) return;
      const count = await deleteOldSigningKeys(vault, scope, activeSigning);
      setDeleting(false);
      await refresh();
      return `Deleted ${count} old signing key${count === 1 ? "" : "s"} from this browser.`;
    });

  return (
    <section className="card stack" aria-labelledby="key-versions">
      <div>
        <h2 id="key-versions">Your keys on the network</h2>
        <p className="sub">Every registered version. Revoking a version is permanent.</p>
      </div>
      {!versions && <p className="fine">Reading your key versions…</p>}
      {versions &&
        (["x-wing", "ml-dsa-65"] as const).map((algorithm) => (
          <div key={algorithm} className="stack-tight">
            <h3>{NAMES[algorithm]}</h3>
            {versions[algorithm].length === 0 && <p className="fine">Not registered.</p>}
            <ul className="plain-list">
              {versions[algorithm].map((key) => (
                <li key={key.version} className="row-between">
                  <span>{`Version ${key.version}: ${key.revoked ? "revoked" : key.active ? "active" : "replaced"}`}</span>
                  {!key.revoked && (
                    <button
                      type="button"
                      className="btn ghost small"
                      onClick={() => onRevokeClick(algorithm, key)}
                      disabled={prepare.busy || revoke.busy}
                      aria-label={`Revoke ${NAMES[algorithm].toLowerCase()} version ${key.version}`}
                    >
                      Revoke
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {status === "unlocked" && (
              <button type="button" className="btn secondary small" onClick={() => onRotate(algorithm)} disabled={rotate.busy}>
                {`Rotate: create a new ${algorithm === "x-wing" ? "encryption" : "signing"} key`}
              </button>
            )}
          </div>
        ))}
      <ActionStatus action={prepare} />
      {pending && (
        <ConfirmPanel
          title={`Revoke ${NAMES[pending.algorithm].toLowerCase()} version ${pending.key.version}`}
          consequences={pending.consequences}
          confirmLabel="Revoke this version"
          action={revoke}
          onConfirm={onRevoke}
          onBack={() => setPending(undefined)}
        />
      )}
      <ActionStatus action={rotate} />
      {rotate.done && <Link href="/keys">Go to the Keys page</Link>}
      {status !== "unlocked" && <p className="fine">Unlock your keys on the Keys page to rotate them.</p>}
      {status === "unlocked" && oldSigning > 0 && !deleting && (
        <button type="button" className="btn ghost small" onClick={() => setDeleting(true)}>
          {`Delete ${oldSigning} old signing key${oldSigning === 1 ? "" : "s"} from this browser`}
        </button>
      )}
      {deleting && (
        <ConfirmPanel
          title="Delete old signing keys from this browser"
          consequences={[
            `${oldSigning} signing key${oldSigning === 1 ? "" : "s"} older than your active version will be deleted from this browser.`,
            "Old signatures stay valid: they are checked with the public keys on the network.",
            "Backup files you saved earlier still contain these keys. Delete those files if you no longer need them.",
          ]}
          confirmLabel="Delete them"
          action={remove}
          onConfirm={onDelete}
          onBack={() => setDeleting(false)}
        />
      )}
      {remove.done && <p className="fine">{remove.done}</p>}
    </section>
  );
}
