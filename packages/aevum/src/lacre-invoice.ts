import { isAddressEqual, keccak256, type Address, type Hex, type PublicClient } from "viem";
import { lacreAbi } from "./lacre.ts";

/** `InvoiceStatus` in contracts/src/lacre/LacreTypes.sol. */
export const LACRE_INVOICE_STATUS = { none: 0, open: 1, paid: 2, cancelled: 3 } as const;
export type LacreInvoiceStatus = (typeof LACRE_INVOICE_STATUS)[keyof typeof LACRE_INVOICE_STATUS];

/** An invoice as the contract stores it, plus the payer key version, ciphertext and signature from its event. */
export interface LacreInvoiceRecord {
  readonly invoiceId: Hex;
  readonly merchant: Address;
  readonly payer: Address;
  readonly amount: bigint;
  readonly status: LacreInvoiceStatus;
  readonly signingKeyVersion: number;
  readonly payerKeyVersion: number;
  readonly createdBlock: bigint;
  readonly ciphertextHash: Hex;
  readonly ciphertext: Hex;
  readonly signature: Hex;
}

/** The fields `open()` in @lacre/crypto verifies: all from the contract's storage, never from the event. */
export interface LacreOnChainInvoice {
  readonly invoiceId: Hex;
  readonly merchant: Address;
  readonly payer: Address;
  readonly amount: bigint;
  readonly signingKeyVersion: number;
  readonly ciphertextHash: Hex;
}

export type LacreInvoiceErrorCode =
  | "INVALID_ID"
  | "UNKNOWN_INVOICE"
  | "EVENT_NOT_FOUND"
  | "EVENT_AMBIGUOUS"
  | "EVENT_MISMATCH"
  | "CIPHERTEXT_HASH_MISMATCH";

export class LacreInvoiceError extends Error {
  readonly code: LacreInvoiceErrorCode;

  constructor(code: LacreInvoiceErrorCode, message: string) {
    super(message);
    this.name = "LacreInvoiceError";
    this.code = code;
  }
}

/** The two client calls the reader needs (a viem PublicClient has both). */
export type LacreInvoiceReader = Pick<PublicClient, "readContract" | "getContractEvents">;

const INVOICE_ID = /^0x[0-9a-fA-F]{64}$/;

/** True only for exactly 32 bytes of hex with a `0x` prefix: no spaces, no other length. */
export function isInvoiceId(value: string): value is Hex {
  return INVOICE_ID.test(value);
}

const sameHex = (a: string | undefined, b: string): boolean => a !== undefined && a.toLowerCase() === b.toLowerCase();
const sameAddress = (a: Address | undefined, b: Address): boolean => a !== undefined && isAddressEqual(a, b);

/**
 * Reads invoice `invoiceId`: `invoiceOf(id)`, then the single `InvoiceCreated` event at the block the
 * contract stored (Aevum limits eth_getLogs to 1,000 blocks). The RPC is not trusted, so the event must
 * come from `lacre` at that block and repeat the stored fields, and its ciphertext must hash to the
 * stored hash. `open()` still verifies the signature and decrypts.
 */
export async function readLacreInvoice(
  client: LacreInvoiceReader,
  lacre: Address,
  invoiceId: Hex,
): Promise<LacreInvoiceRecord> {
  if (!isInvoiceId(invoiceId)) throw new LacreInvoiceError("INVALID_ID", "An invoice id is exactly 32 bytes of hex");
  const read = { address: lacre, abi: lacreAbi } as const;
  const stored = await client.readContract({ ...read, functionName: "invoiceOf", args: [invoiceId] });
  if (stored.status === LACRE_INVOICE_STATUS.none) {
    throw new LacreInvoiceError("UNKNOWN_INVOICE", `No invoice ${invoiceId} on this contract`);
  }
  const logs = await client.getContractEvents({
    ...read,
    eventName: "InvoiceCreated",
    args: { id: invoiceId },
    fromBlock: stored.createdBlock,
    toBlock: stored.createdBlock,
  });
  if (logs.length > 1) throw new LacreInvoiceError("EVENT_AMBIGUOUS", `More than one InvoiceCreated event for ${invoiceId}`);
  const [log] = logs;
  if (!log) throw new LacreInvoiceError("EVENT_NOT_FOUND", `No InvoiceCreated event for ${invoiceId}`);
  const { args } = log;
  const { payerKeyVersion, ciphertext, signature } = args;
  const matches =
    sameAddress(log.address, lacre) &&
    log.blockNumber === stored.createdBlock &&
    sameHex(args.id, invoiceId) &&
    sameAddress(args.merchant, stored.merchant) &&
    sameAddress(args.payer, stored.payer) &&
    args.amount === stored.amount &&
    args.signingKeyVersion === stored.signingKeyVersion &&
    sameHex(args.ciphertextHash, stored.ciphertextHash);
  if (!matches || payerKeyVersion === undefined || ciphertext === undefined || signature === undefined) {
    throw new LacreInvoiceError("EVENT_MISMATCH", `The InvoiceCreated event for ${invoiceId} does not match the contract`);
  }
  if (!sameHex(keccak256(ciphertext), stored.ciphertextHash)) {
    throw new LacreInvoiceError("CIPHERTEXT_HASH_MISMATCH", "The ciphertext does not match the hash stored on-chain");
  }
  return {
    invoiceId,
    merchant: stored.merchant,
    payer: stored.payer,
    amount: stored.amount,
    status: stored.status as LacreInvoiceStatus,
    signingKeyVersion: stored.signingKeyVersion,
    payerKeyVersion,
    createdBlock: stored.createdBlock,
    ciphertextHash: stored.ciphertextHash,
    ciphertext,
    signature,
  };
}

/** The storage fields of `record`, in the shape `open()` takes as `invoice`. */
export function onChainInvoice(record: LacreInvoiceRecord): LacreOnChainInvoice {
  const { invoiceId, merchant, payer, amount, signingKeyVersion, ciphertextHash } = record;
  return { invoiceId, merchant, payer, amount, signingKeyVersion, ciphertextHash };
}
