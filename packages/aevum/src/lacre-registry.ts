import { hexToString, isAddressEqual, keccak256, type Address, type PublicClient } from "viem";
import { lacreAbi } from "./lacre.ts";

/** `KeyKind` in contracts/src/lacre/LacreTypes.sol. */
export const LACRE_KEY_KIND = { encryption: 0, signing: 1 } as const;
export type LacreKeyKind = (typeof LACRE_KEY_KIND)[keyof typeof LACRE_KEY_KIND];

/** One key version as stored by Lacre, with the full key from its `KeyPublished` event. */
export interface LacreKeyRecord {
  readonly account: Address;
  readonly version: number;
  readonly serialized: string;
  readonly keyHash: `0x${string}`;
  readonly revoked: boolean;
}

/**
 * Reads `account`'s key of `kind` from the Lacre registry: the requested version (or the active one),
 * its stored hash, block and revoked flag, then the full key from the `KeyPublished` event at that
 * single block (Aevum limits eth_getLogs to 1,000 blocks). Callers still check the hash themselves.
 */
export async function readLacreKey(
  client: PublicClient,
  lacre: Address,
  account: Address,
  kind: LacreKeyKind,
  version?: number,
): Promise<LacreKeyRecord> {
  const read = { address: lacre, abi: lacreAbi } as const;
  const [activeVersion] = await client.readContract({ ...read, functionName: "activeKey", args: [account, kind] });
  const wanted = version ?? activeVersion;
  if (wanted === 0 || wanted > activeVersion) throw new Error(`${account} has no key version ${wanted} of kind ${kind}`);
  const stored = await client.readContract({ ...read, functionName: "keyVersion", args: [account, kind, wanted] });
  const logs = await client.getContractEvents({
    ...read,
    eventName: "KeyPublished",
    args: { account, kind, version: wanted },
    fromBlock: stored.blockNumber,
    toBlock: stored.blockNumber,
  });
  // The RPC is not trusted: exactly one event, from this contract at the stored block, for this
  // account, kind and version, whose hash and public key bytes both match registry storage.
  const [event] = logs;
  const publicKey = event?.args.publicKey;
  const matches =
    logs.length === 1 &&
    event !== undefined &&
    publicKey !== undefined &&
    isAddressEqual(event.address, lacre) &&
    event.blockNumber === stored.blockNumber &&
    event.args.account !== undefined &&
    isAddressEqual(event.args.account, account) &&
    event.args.kind === kind &&
    event.args.version === wanted &&
    event.args.keyHash?.toLowerCase() === stored.keyHash.toLowerCase() &&
    keccak256(publicKey).toLowerCase() === stored.keyHash.toLowerCase();
  if (!matches) throw new Error(`The KeyPublished event for ${account} version ${wanted} does not match the registry`);
  return {
    account,
    version: wanted,
    serialized: hexToString(publicKey),
    keyHash: stored.keyHash,
    revoked: stored.revoked,
  };
}

/**
 * A chain-backed registry reader for `open()` in @lacre/crypto. `open` asks it for the merchant's key
 * at the invoice's stored version and re-checks account, version, revocation and hash itself.
 */
export function lacreRegistry(client: PublicClient, lacre: Address) {
  return {
    signingKey: (account: string, version: number) =>
      readLacreKey(client, lacre, account as Address, LACRE_KEY_KIND.signing, version),
    encryptionKey: (account: string, version?: number) =>
      readLacreKey(client, lacre, account as Address, LACRE_KEY_KIND.encryption, version),
  };
}
