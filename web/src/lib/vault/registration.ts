// After `publishKey` lands: find the version the registry assigned (design, section 2 and review item 2).
// Read on the app's own RPC, at the receipt's block only, filtered by the key's own account and kind, and
// matched on keyHash. Anyone can publish a copy of someone else's public key, so the hash alone is not enough.
import { isAddressEqual, type Address, type Hex, type PublicClient } from "viem";
import { LACRE_KEY_KIND, lacreAbi } from "@aevum-kit/aevum";
import { VaultError } from "./errors.ts";
import type { KeyAlgorithm } from "./format.ts";
import type { PublishedKey } from "./vault.ts";

export interface PublishedKeyQuery {
  readonly account: Address;
  readonly algorithm: KeyAlgorithm;
  readonly keyHash: Hex;
  /** The block of the `publishKey` receipt, read on the app's RPC. */
  readonly blockNumber: bigint;
}

const KIND: Readonly<Record<KeyAlgorithm, number>> = { "x-wing": LACRE_KEY_KIND.encryption, "ml-dsa-65": LACRE_KEY_KIND.signing };

export async function findPublishedKey(
  client: Pick<PublicClient, "getContractEvents">,
  lacre: Address,
  query: PublishedKeyQuery,
): Promise<PublishedKey> {
  const kind = KIND[query.algorithm];
  const logs = await client.getContractEvents({
    address: lacre,
    abi: lacreAbi,
    eventName: "KeyPublished",
    args: { account: query.account, kind },
    fromBlock: query.blockNumber,
    toBlock: query.blockNumber,
  });
  const matches = logs.filter(
    (log) =>
      isAddressEqual(log.address, lacre) &&
      log.blockNumber === query.blockNumber &&
      log.args.account !== undefined &&
      isAddressEqual(log.args.account, query.account) &&
      log.args.kind === kind &&
      log.args.keyHash?.toLowerCase() === query.keyHash.toLowerCase() &&
      typeof log.args.version === "number",
  );
  const [match] = matches;
  if (matches.length !== 1 || match?.args.version === undefined) throw new VaultError("REGISTRATION_NOT_FOUND");
  return { account: query.account, algorithm: query.algorithm, keyHash: query.keyHash, version: match.args.version };
}
