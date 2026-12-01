// Key versions on the Receipts and control screen (task 9): what is registered, what revoking a version
// would block (addition 1), revocation confirmed on our RPC (addition 5), rotation only through the
// vault's backup rule (addition 2), and deleting old signing secrets on request (task 5 design, section 7).
import { encodeFunctionData, type Address, type Hex, type PublicClient } from "viem";
import { LACRE_KEY_KIND, lacreAbi } from "@aevum-kit/aevum";
import { generateEncryptionKeyPair, generateSigningKeyPair, serializePublicKey } from "@lacre/crypto";
import { keysForScope } from "../keys/flow.ts";
import type { BackupScope } from "../vault/backup.ts";
import type { KeyAlgorithm } from "../vault/format.ts";
import type { Vault } from "../vault/vault.ts";
import { ControlError } from "./errors.ts";
import type { ReceiptRow } from "./receipts.ts";

export const KIND: Readonly<Record<KeyAlgorithm, number>> = { "x-wing": LACRE_KEY_KIND.encryption, "ml-dsa-65": LACRE_KEY_KIND.signing };

export interface KeyVersionInfo {
  readonly version: number;
  readonly keyHash: Hex;
  readonly revoked: boolean;
  readonly active: boolean;
}

type Reader = Pick<PublicClient, "readContract">;
export type Send = (tx: { to: Address; data: Hex }) => Promise<{ readonly blockNumber: bigint }>;

/** Every registered version of `algorithm` for `account`, newest first, from registry storage. */
export async function readKeyVersions(client: Reader, lacre: Address, account: Address, algorithm: KeyAlgorithm): Promise<readonly KeyVersionInfo[]> {
  const kind = KIND[algorithm];
  const read = { address: lacre, abi: lacreAbi } as const;
  const [active] = await client.readContract({ ...read, functionName: "activeKey", args: [account, kind] });
  const versions: KeyVersionInfo[] = [];
  for (let version = active; version >= 1; version--) {
    const stored = await client.readContract({ ...read, functionName: "keyVersion", args: [account, kind, version] });
    versions.push({ version, keyHash: stored.keyHash, revoked: stored.revoked, active: version === active });
  }
  return versions;
}

/**
 * What revoking one version blocks. A signing version: every open invoice you signed with it can no
 * longer be paid. An encryption version: no existing invoice (they stay readable and payable), but if it
 * is the active one, nobody can send you new invoices until you register a new key. The same holds for an
 * active signing version and the invoices you can create.
 */
export function revocationImpact(
  rows: readonly ReceiptRow[],
  key: { readonly algorithm: KeyAlgorithm; readonly version: number; readonly active: boolean },
): { blockedOpenInvoices: number; stopsNewInvoices: boolean } {
  const blocked =
    key.algorithm === "ml-dsa-65"
      ? rows.filter((r) => r.role === "merchant" && r.status === 1 && r.signingKeyVersion === key.version).length
      : 0;
  return { blockedOpenInvoices: blocked, stopsNewInvoices: key.active };
}

/** Sends revokeKey for one of the account's versions, then requires our RPC to show it revoked. */
export async function revokeKeyVersion(deps: {
  readonly send: Send;
  readonly rpc: Reader;
  readonly lacre: Address;
  readonly account: Address;
  readonly algorithm: KeyAlgorithm;
  readonly version: number;
}): Promise<void> {
  const { send, rpc, lacre, account, algorithm, version } = deps;
  const kind = KIND[algorithm];
  const read = { address: lacre, abi: lacreAbi } as const;
  const [active] = await rpc.readContract({ ...read, functionName: "activeKey", args: [account, kind] });
  if (!Number.isInteger(version) || version < 1 || version > active) throw new ControlError("UNKNOWN_VERSION");
  const before = await rpc.readContract({ ...read, functionName: "keyVersion", args: [account, kind, version] });
  if (before.revoked) throw new ControlError("ALREADY_REVOKED");
  await send({ to: lacre, data: encodeFunctionData({ abi: lacreAbi, functionName: "revokeKey", args: [kind, version] }) });
  const after = await rpc.readContract({ ...read, functionName: "keyVersion", args: [account, kind, version] });
  if (!after.revoked) throw new ControlError("NOT_CONFIRMED");
}

/**
 * Rotation step 1 (addition 2): one new key of `algorithm`, stored at version 0. The Keys screen then
 * requires a new backup and the re-import check before it can be registered; there is no other path.
 */
export async function startRotation(vault: Vault, scope: BackupScope, algorithm: KeyAlgorithm): Promise<string> {
  const pending = keysForScope(await vault.listKeys(), scope).some((k) => k.algorithm === algorithm && k.keyVersion === 0);
  if (pending) throw new ControlError("ROTATION_PENDING");
  const pair = algorithm === "x-wing" ? await generateEncryptionKeyPair() : await generateSigningKeyPair();
  return vault.addKey({ ...scope, publicKey: serializePublicKey(pair.publicKey), secretKey: pair.secretKey });
}

/** Deletes this browser's ML-DSA-65 secrets of every registered version except `activeVersion`. Returns how many. */
export async function deleteOldSigningKeys(vault: Vault, scope: BackupScope, activeVersion: number): Promise<number> {
  const old = keysForScope(await vault.listKeys(), scope).filter(
    (k) => k.algorithm === "ml-dsa-65" && k.keyVersion > 0 && k.keyVersion !== activeVersion,
  );
  for (const key of old) await vault.deleteKey(key.id);
  return old.length;
}
