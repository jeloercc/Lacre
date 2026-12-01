// The Merchant screen's logic (task 7, plan additions 1 to 5): a checksummed payer, an exact amount, the
// payer's active X-Wing key checked against the registry and its event on our RPC, a confirmation draft
// that is exactly what the payer will see, and an invoice whose id is recomputed and checked against the
// InvoiceCreated event on our RPC before the /pay link is shown.
import { bytesToHex, encodeFunctionData, formatUnits, type Address, type Hex, type PublicClient } from "viem";
import { LACRE_KEY_KIND, TUSD8_DECIMALS, lacreAbi, readLacreInvoice, readLacreKey } from "@aevum-kit/aevum";
import {
  MAX_AMOUNT,
  invoiceId,
  parseEncryptionPublicKey,
  parseSigningPublicKey,
  randomSalt,
  seal,
  verifyInvoiceSignature,
  type PublicKey,
  type SecretKey,
} from "@lacre/crypto";
import { parseStrictAddress } from "../format.ts";
import { keysForScope } from "../keys/flow.ts";
import type { Vault } from "../vault/vault.ts";
import { decodeInvoiceText, encodeInvoiceText, type InvoiceText } from "./text.ts";

export type MerchantErrorCode =
  | "PAYER_INVALID"
  | "PAYER_CHECKSUM"
  | "PAYER_IS_MERCHANT"
  | "AMOUNT_INVALID"
  | "AMOUNT_TOO_SMALL"
  | "AMOUNT_TOO_LARGE"
  | "PAYER_NO_KEY"
  | "PAYER_KEY_REVOKED"
  | "PAYER_KEY_INVALID"
  | "MERCHANT_NO_KEY"
  | "MERCHANT_KEY_REVOKED"
  | "MERCHANT_KEY_MISSING"
  | "SIGNATURE_CHECK_FAILED"
  | "INVOICE_MISMATCH";

const MESSAGES: Readonly<Record<MerchantErrorCode, string>> = {
  PAYER_INVALID: "Enter the payer's wallet address: 0x followed by 40 hexadecimal characters.",
  PAYER_CHECKSUM: "Paste the payer's address with its original upper and lower case (EIP-55 checksum). This one does not match its checksum.",
  PAYER_IS_MERCHANT: "The payer can't be your own account.",
  AMOUNT_INVALID: "Enter the amount as a number with at most 6 decimals, for example 12.50.",
  AMOUNT_TOO_SMALL: "The amount must be at least 0.000001 tUSD8.",
  AMOUNT_TOO_LARGE: "The amount is too large.",
  PAYER_NO_KEY: "The payer has not registered an encryption key yet. Ask them to open the Keys page first.",
  PAYER_KEY_REVOKED: "The payer revoked their encryption key. Ask them to register a new one.",
  PAYER_KEY_INVALID: "The payer's registered key could not be verified on the network.",
  MERCHANT_NO_KEY: "Register your signing key on the Keys page first.",
  MERCHANT_KEY_REVOKED: "Your active signing key is revoked. Register a new one on the Keys page.",
  MERCHANT_KEY_MISSING: "Your registered signing key is not in this browser. Restore your backup on the Keys page.",
  SIGNATURE_CHECK_FAILED:
    "The invoice signature did not check out against your registered key (your keys may have locked while signing). Nothing was sent. Try again.",
  INVOICE_MISMATCH: "The invoice on the network does not match what was sent. No link was created.",
};

export class MerchantError extends Error {
  readonly code: MerchantErrorCode;

  constructor(code: MerchantErrorCode) {
    super(MESSAGES[code]);
    this.name = "MerchantError";
    this.code = code;
  }
}

type RegistryClient = Pick<PublicClient, "readContract" | "getContractEvents">;

const UNIT = 10n ** BigInt(TUSD8_DECIMALS);
const MAX_INTEGER_DIGITS = 40;
const sameAddress = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** Addition 1: exactly 0x + 40 hex, in its EIP-55 checksummed form (all-lowercase is refused too). */
export function parsePayer(text: string, merchant: Address): Address {
  const parsed = parseStrictAddress(text);
  if (!parsed.ok) throw new MerchantError(parsed.reason === "checksum" ? "PAYER_CHECKSUM" : "PAYER_INVALID");
  if (sameAddress(parsed.address, merchant)) throw new MerchantError("PAYER_IS_MERCHANT");
  return parsed.address;
}

/** Addition 2: decimal text → integer units with tUSD8's 6 decimals, never through floating point. */
export function parseAmount(text: string): bigint {
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]{1,6}))?$/.exec(text.trim());
  if (!match) throw new MerchantError("AMOUNT_INVALID");
  const [, whole = "0", fraction = ""] = match;
  if (whole.length > MAX_INTEGER_DIGITS) throw new MerchantError("AMOUNT_TOO_LARGE");
  const units = BigInt(whole) * UNIT + BigInt(fraction.padEnd(TUSD8_DECIMALS, "0"));
  if (units < 1n) throw new MerchantError("AMOUNT_TOO_SMALL");
  if (units > MAX_AMOUNT) throw new MerchantError("AMOUNT_TOO_LARGE");
  return units;
}

/** Exact, from integer units: 12500000 → "12.5". */
export function formatAmount(units: bigint): string {
  return formatUnits(units, TUSD8_DECIMALS);
}

/** What the confirmation step shows: exactly what the payer will decrypt, plus the on-chain payer and amount. */
export interface InvoiceDraft {
  readonly payer: Address;
  readonly amount: bigint;
  readonly text: InvoiceText;
  readonly plaintext: Uint8Array;
}

export function prepareDraft(
  input: { readonly payer: string; readonly amount: string; readonly description: string; readonly dueDate: string },
  merchant: Address,
): InvoiceDraft {
  const payer = parsePayer(input.payer, merchant);
  const amount = parseAmount(input.amount);
  const plaintext = encodeInvoiceText({ description: input.description, dueDate: input.dueDate });
  return { payer, amount, text: decodeInvoiceText(plaintext), plaintext };
}

export interface PayerKey {
  readonly version: number;
  readonly publicKey: PublicKey<"x-wing">;
}

/** Addition 3: the payer's active X-Wing key, not revoked, its event matching registry storage on our RPC. */
export async function readPayerKey(client: RegistryClient, lacre: Address, payer: Address): Promise<PayerKey> {
  const kind = LACRE_KEY_KIND.encryption;
  const [active, revoked] = await client.readContract({ address: lacre, abi: lacreAbi, functionName: "activeKey", args: [payer, kind] });
  if (active === 0) throw new MerchantError("PAYER_NO_KEY");
  if (revoked) throw new MerchantError("PAYER_KEY_REVOKED");
  try {
    const record = await readLacreKey(client as PublicClient, lacre, payer, kind, active);
    if (record.revoked) throw new MerchantError("PAYER_KEY_REVOKED");
    return { version: active, publicKey: parseEncryptionPublicKey(record.serialized, record.keyHash) };
  } catch (error: unknown) {
    if (error instanceof MerchantError) throw error;
    throw new MerchantError("PAYER_KEY_INVALID");
  }
}

/** The vault's ML-DSA-65 key that is the merchant's active, unrevoked registered version. */
async function merchantSigningKey(
  client: RegistryClient,
  lacre: Address,
  vault: Vault,
  chainId: bigint,
  merchant: Address,
): Promise<{ id: string; version: number; publicKey: PublicKey<"ml-dsa-65"> }> {
  const kind = LACRE_KEY_KIND.signing;
  const read = { address: lacre, abi: lacreAbi } as const;
  const [active, revoked] = await client.readContract({ ...read, functionName: "activeKey", args: [merchant, kind] });
  if (active === 0) throw new MerchantError("MERCHANT_NO_KEY");
  if (revoked) throw new MerchantError("MERCHANT_KEY_REVOKED");
  const stored = await client.readContract({ ...read, functionName: "keyVersion", args: [merchant, kind, active] });
  const key = keysForScope(await vault.listKeys(), { chainId, contract: lacre, account: merchant }).find(
    (k) => k.algorithm === "ml-dsa-65" && k.keyVersion === active && k.publicKeyHash === stored.keyHash.toLowerCase(),
  );
  if (!key) throw new MerchantError("MERCHANT_KEY_MISSING");
  return { id: key.id, version: active, publicKey: parseSigningPublicKey(key.publicKey, stored.keyHash) };
}

export interface CreateInvoiceDeps {
  readonly vault: Vault;
  readonly rpc: RegistryClient;
  readonly lacre: Address;
  readonly chainId: bigint;
  /** The connected account; the contract uses msg.sender as the merchant. */
  readonly merchant: Address;
  /** Sends through the guarded wallet and returns the receipt read on the app's RPC. */
  readonly send: (tx: { to: Address; data: Hex }) => Promise<{ readonly blockNumber: bigint }>;
  readonly draft: InvoiceDraft;
}

export interface CreatedInvoice {
  readonly invoiceId: Hex;
  /** `/pay?id=…`: only the public invoice id, nothing secret. */
  readonly path: string;
}

/**
 * Seals and signs the draft, sends createInvoice, then (addition 5) recomputes the id from merchant and
 * salt and requires the InvoiceCreated event and storage read on our RPC to match everything that was sent.
 */
export async function createInvoice(deps: CreateInvoiceDeps): Promise<CreatedInvoice> {
  const { vault, rpc, lacre, chainId, merchant, send, draft } = deps;
  if (sameAddress(draft.payer, merchant)) throw new MerchantError("PAYER_IS_MERCHANT");
  const payerKey = await readPayerKey(rpc, lacre, draft.payer);
  const signing = await merchantSigningKey(rpc, lacre, vault, chainId, merchant);
  const salt = randomSalt();
  const sealed = await vault.withSecretKey(
    signing.id,
    "sign",
    (key) =>
      seal({
        plaintext: draft.plaintext,
        chainId,
        contract: lacre,
        merchant,
        salt,
        payer: draft.payer,
        amount: draft.amount,
        payerEncryptionKey: payerKey.publicKey,
        merchantSigningKey: key as SecretKey<"ml-dsa-65">,
      }),
    { activeVersion: signing.version },
  );
  const id = invoiceId(merchant, salt);
  if (id !== sealed.invoiceId) throw new MerchantError("INVOICE_MISMATCH");
  // Security review 3: never publish a signature the payer would refuse (a key zeroed mid-signature by a
  // lock, or a vault secret that doesn't belong to the registered public key).
  try {
    await verifyInvoiceSignature({
      chainId,
      contract: lacre,
      invoiceId: id,
      payer: draft.payer,
      amount: draft.amount,
      ciphertextHash: sealed.ciphertextHash,
      signature: sealed.signature,
      merchantSigningKey: signing.publicKey,
    });
  } catch {
    throw new MerchantError("SIGNATURE_CHECK_FAILED");
  }

  const receipt = await send({
    to: lacre,
    data: encodeFunctionData({
      abi: lacreAbi,
      functionName: "createInvoice",
      args: [salt, draft.payer, draft.amount, bytesToHex(sealed.ciphertext), bytesToHex(sealed.signature)],
    }),
  });

  let record;
  try {
    record = await readLacreInvoice(rpc, lacre, id);
  } catch {
    throw new MerchantError("INVOICE_MISMATCH");
  }
  const matches =
    sameAddress(record.merchant, merchant) &&
    sameAddress(record.payer, draft.payer) &&
    record.amount === draft.amount &&
    record.ciphertextHash.toLowerCase() === sealed.ciphertextHash.toLowerCase() &&
    record.createdBlock === receipt.blockNumber &&
    record.signingKeyVersion === signing.version &&
    record.payerKeyVersion === payerKey.version;
  if (!matches) throw new MerchantError("INVOICE_MISMATCH");
  return { invoiceId: id, path: `/pay?id=${id}` };
}
