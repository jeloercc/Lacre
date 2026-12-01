// The Customer pay screen's logic (task 8, requirements 5 and 6, additions F and task-8 1 to 5).
// Open: the invoice and its event are read on our RPC, then `open()` verifies the merchant's signature
// with the registry key and decrypts with one use of the payer's secret. Pay: an EIP-3009
// ReceiveWithAuthorization for exactly the on-chain amount, to the Lacre contract, with the nonce the
// contract requires; the token's domain is checked against DOMAIN_SEPARATOR() first. Right before
// signing, status and balances are read again; the signature must come from the payer; the payment is
// confirmed on our RPC. Nothing here runs by itself: every payment starts from an explicit click.
import {
  domainSeparator,
  encodeAbiParameters,
  encodeFunctionData,
  hexToBytes,
  keccak256,
  parseAbi,
  parseEventLogs,
  parseSignature,
  recoverTypedDataAddress,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import {
  LACRE_INVOICE_STATUS,
  LacreInvoiceError,
  erc20Abi,
  lacreAbi,
  lacreRegistry,
  onChainInvoice,
  readLacreInvoice,
  receiveWithAuthorizationTypes,
  tusd8Domain,
  type LacreInvoiceRecord,
} from "@aevum-kit/aevum";
import { LacreCryptoError, open, type SecretKey } from "@lacre/crypto";
import { keysForScope } from "../keys/flow.ts";
import { VaultError } from "../vault/errors.ts";
import type { Vault } from "../vault/vault.ts";
import { sendLegacyTransaction, signTypedData, type WalletSession } from "../wallet/guarded.ts";
import { decodeInvoiceText, type InvoiceText } from "./text.ts";

export type PayErrorCode =
  | "INVALID_ID"
  | "INVOICE_NOT_FOUND"
  | "INVOICE_INVALID"
  | "NOT_PAYER"
  | "PAYER_KEY_MISSING"
  | "MERCHANT_KEY_REVOKED"
  | "INVOICE_NOT_OPEN"
  | "DOMAIN_MISMATCH"
  | "NONCE_MISMATCH"
  | "INSUFFICIENT_TUSD8"
  | "INSUFFICIENT_GAS"
  | "WRONG_ACCOUNT"
  | "WRONG_SIGNER"
  | "PLAN_EXPIRED"
  | "PAYMENT_NOT_CONFIRMED"
  | "PAYMENT_MISMATCH";

const MESSAGES: Readonly<Record<PayErrorCode, string>> = {
  INVALID_ID: "This payment link is not valid: the invoice number must be 0x followed by 64 hexadecimal characters.",
  INVOICE_NOT_FOUND: "There is no invoice with this number on the network.",
  INVOICE_INVALID: "This invoice failed verification: its content or signature does not match what is on the network. Do not pay it.",
  NOT_PAYER: "This invoice is addressed to another account. Connect the payer's wallet account.",
  PAYER_KEY_MISSING: "The key this invoice was encrypted to is not in this browser. Restore your backup on the Keys page.",
  MERCHANT_KEY_REVOKED: "The merchant revoked the key that signed this invoice. Do not pay it; ask the merchant for a new invoice.",
  INVOICE_NOT_OPEN: "This invoice is no longer open (already paid or cancelled). Nothing was sent.",
  DOMAIN_MISMATCH: "The token contract does not match the expected tUSD8 signing domain. Nothing was signed.",
  NONCE_MISMATCH: "The payment authorization number does not match the contract. Nothing was signed.",
  INSUFFICIENT_TUSD8: "Your tUSD8 balance is lower than the invoice amount. Nothing was sent.",
  INSUFFICIENT_GAS: "You don't have enough tQDAY to pay the network fee. Nothing was sent.",
  WRONG_ACCOUNT: "Your wallet is connected with an account that is not this invoice's payer. Nothing was signed.",
  WRONG_SIGNER: "The signature did not come from the payer's account. Nothing was sent.",
  PLAN_EXPIRED: "The payment authorization is about to expire. Review the payment again.",
  PAYMENT_NOT_CONFIRMED: "The transaction landed, but the network does not show this invoice as paid. Check it before trying again.",
  PAYMENT_MISMATCH:
    "The payment record in the transaction does not match the invoice you were shown. Check the transaction on the explorer.",
};

export class PayError extends Error {
  readonly code: PayErrorCode;

  constructor(code: PayErrorCode) {
    super(MESSAGES[code]);
    this.name = "PayError";
    this.code = code;
  }
}

/** Same window as the step 5 end-to-end run; the contract allows at most 1 hour after the payment block. */
export const AUTHORIZATION_SECONDS = 600n;
/** An authorization this close to `validBefore` is reviewed again rather than signed. */
export const PLAN_MARGIN_SECONDS = 60n;
/** Upper bound for payWithAuthorization's gas (measured: about 115,000 on `make fork`), for the fee check. */
export const PAY_GAS_LIMIT = 250_000n;

const DOMAIN_SEPARATOR_ABI = parseAbi(["function DOMAIN_SEPARATOR() view returns (bytes32)"]);
const ID = /^0x[0-9a-fA-F]{64}$/;
const sameAddress = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

type ReadClient = Pick<PublicClient, "readContract" | "getContractEvents" | "getBlock" | "getBalance" | "getGasPrice">;

/** Addition F: the `id` query parameter must be exactly 32 bytes of hex. Returned in lowercase. */
export function parseInvoiceIdParam(value: string | null | undefined): Hex {
  if (typeof value !== "string" || !ID.test(value)) throw new PayError("INVALID_ID");
  return value.toLowerCase() as Hex;
}

export interface OpenedInvoice {
  /** On-chain fields, verified: merchant, payer, amount, status, key versions. */
  readonly record: LacreInvoiceRecord;
  /** Merchant-written text: shown apart, labelled as written by the merchant. */
  readonly text: InvoiceText;
}

export interface OpenDeps {
  readonly vault: Vault;
  readonly rpc: ReadClient;
  readonly lacre: Address;
  readonly chainId: bigint;
  /** The connected account: it must be the invoice's payer. */
  readonly account: Address;
  readonly invoiceId: Hex;
}

/** Reads, verifies and decrypts. The payer's secret is used for this one `open()` and zeroed by the vault. */
export async function openInvoice({ vault, rpc, lacre, chainId, account, invoiceId }: OpenDeps): Promise<OpenedInvoice> {
  let record: LacreInvoiceRecord;
  try {
    record = await readLacreInvoice(rpc, lacre, invoiceId);
  } catch (error: unknown) {
    if (error instanceof LacreInvoiceError && error.code === "UNKNOWN_INVOICE") throw new PayError("INVOICE_NOT_FOUND");
    if (error instanceof LacreInvoiceError && error.code === "INVALID_ID") throw new PayError("INVALID_ID");
    throw new PayError("INVOICE_INVALID");
  }
  if (!sameAddress(record.payer, account)) throw new PayError("NOT_PAYER");
  const key = keysForScope(await vault.listKeys(), { chainId, contract: lacre, account }).find(
    (k) => k.algorithm === "x-wing" && k.keyVersion === record.payerKeyVersion,
  );
  if (!key) throw new PayError("PAYER_KEY_MISSING");

  let plaintext: Uint8Array;
  try {
    plaintext = await vault.withSecretKey(key.id, "decrypt", (secret) =>
      open({
        chainId,
        contract: lacre,
        invoice: onChainInvoice(record),
        ciphertext: hexToBytes(record.ciphertext),
        signature: hexToBytes(record.signature),
        registry: lacreRegistry(rpc as PublicClient, lacre),
        payerSecretKey: secret as SecretKey<"x-wing">,
      }),
    );
  } catch (error: unknown) {
    if (error instanceof VaultError) throw error;
    if (error instanceof LacreCryptoError && error.code === "KEY_REVOKED") throw new PayError("MERCHANT_KEY_REVOKED");
    throw new PayError("INVOICE_INVALID");
  }
  try {
    return { record, text: decodeInvoiceText(plaintext) };
  } catch {
    throw new PayError("INVOICE_INVALID");
  } finally {
    plaintext.fill(0);
  }
}

/** What the wallet will be asked to sign (addition 2 shows these fields before the prompt). */
export interface PaymentPlan {
  readonly invoiceId: Hex;
  readonly payer: Address;
  /** The merchant shown as the signer: the InvoicePaid log must name the same one. */
  readonly merchant: Address;
  /** The block the invoice was created in, for the explorer link shown before paying. */
  readonly createdBlock: bigint;
  readonly amount: bigint;
  /** The authorization's `to`: the Lacre contract, which pulls the tokens and pays the merchant. */
  readonly recipient: Address;
  readonly token: Address;
  readonly validBefore: bigint;
  readonly typedData: {
    readonly domain: ReturnType<typeof tusd8Domain>;
    readonly types: typeof receiveWithAuthorizationTypes;
    readonly primaryType: "ReceiveWithAuthorization";
    readonly message: {
      readonly from: Address;
      readonly to: Address;
      readonly value: bigint;
      readonly validAfter: bigint;
      readonly validBefore: bigint;
      readonly nonce: Hex;
    };
  };
}

/**
 * Security review 1: the receipt's InvoicePaid log (from Lacre, exactly one) must name the invoice, payer,
 * merchant and amount that were shown. It narrows what a lying RPC can get away with; it is still the same
 * RPC (see the threat model, "Single RPC").
 */
function assertPaidAsShown(receipt: TransactionReceipt, lacre: Address, plan: PaymentPlan): void {
  const fromLacre = receipt.logs.filter((log) => log.address.toLowerCase() === lacre.toLowerCase());
  const paid = parseEventLogs({ abi: lacreAbi, logs: fromLacre, eventName: "InvoicePaid", strict: true });
  const [event] = paid;
  const matches =
    paid.length === 1 &&
    event !== undefined &&
    event.args.id.toLowerCase() === plan.invoiceId.toLowerCase() &&
    event.args.payer.toLowerCase() === plan.payer.toLowerCase() &&
    event.args.merchant.toLowerCase() === plan.merchant.toLowerCase() &&
    event.args.amount === plan.amount;
  if (!matches) throw new PayError("PAYMENT_MISMATCH");
}

/** `Lacre.authorizationNonce(id)`: keccak256(abi.encode(lacre, id)). */
function authorizationNonce(lacre: Address, id: Hex): Hex {
  return keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [lacre, id]));
}

/**
 * The authorization for exactly the on-chain amount, to Lacre, valid from now (chain time) for
 * AUTHORIZATION_SECONDS. The nonce is computed here and must equal the contract's; the EIP-712 domain
 * must hash to the token's own DOMAIN_SEPARATOR(), both read on our RPC.
 */
export async function preparePayment(deps: {
  readonly rpc: ReadClient;
  readonly lacre: Address;
  readonly token: Address;
  readonly chainId: bigint;
  readonly record: LacreInvoiceRecord;
}): Promise<PaymentPlan> {
  const { rpc, lacre, token, chainId, record } = deps;
  const nonce = authorizationNonce(lacre, record.invoiceId);
  const contractNonce = await rpc.readContract({ address: lacre, abi: lacreAbi, functionName: "authorizationNonce", args: [record.invoiceId] });
  if (contractNonce.toLowerCase() !== nonce.toLowerCase()) throw new PayError("NONCE_MISMATCH");
  const domain = tusd8Domain(Number(chainId), token);
  const tokenSeparator = await rpc.readContract({ address: token, abi: DOMAIN_SEPARATOR_ABI, functionName: "DOMAIN_SEPARATOR" });
  if (domainSeparator({ domain }).toLowerCase() !== tokenSeparator.toLowerCase()) throw new PayError("DOMAIN_MISMATCH");
  const { timestamp } = await rpc.getBlock();
  const validBefore = timestamp + AUTHORIZATION_SECONDS;
  return {
    invoiceId: record.invoiceId,
    payer: record.payer,
    merchant: record.merchant,
    createdBlock: record.createdBlock,
    amount: record.amount,
    recipient: lacre,
    token,
    validBefore,
    typedData: {
      domain,
      types: receiveWithAuthorizationTypes,
      primaryType: "ReceiveWithAuthorization",
      message: { from: record.payer, to: lacre, value: record.amount, validAfter: 0n, validBefore, nonce },
    },
  };
}

/** Addition 3: right before signing, on our RPC: still open, enough tUSD8, enough tQDAY for the fee. */
export async function checkBeforeSigning(deps: {
  readonly rpc: ReadClient;
  readonly lacre: Address;
  readonly token: Address;
  readonly payer: Address;
  readonly invoiceId: Hex;
  readonly amount: bigint;
}): Promise<void> {
  const { rpc, lacre, token, payer, invoiceId, amount } = deps;
  const invoice = await rpc.readContract({ address: lacre, abi: lacreAbi, functionName: "invoiceOf", args: [invoiceId] });
  if (invoice.status !== LACRE_INVOICE_STATUS.open) throw new PayError("INVOICE_NOT_OPEN");
  if (!sameAddress(invoice.payer, payer) || invoice.amount !== amount) throw new PayError("INVOICE_INVALID");
  const tokenBalance = await rpc.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [payer] });
  if (tokenBalance < amount) throw new PayError("INSUFFICIENT_TUSD8");
  const [nativeBalance, gasPrice] = await Promise.all([rpc.getBalance({ address: payer }), rpc.getGasPrice()]);
  if (nativeBalance < gasPrice * PAY_GAS_LIMIT) throw new PayError("INSUFFICIENT_GAS");
}

export interface PayDeps {
  readonly session: WalletSession;
  readonly rpc: ReadClient;
  readonly lacre: Address;
  readonly token: Address;
  readonly plan: PaymentPlan;
  readonly onSubmitted?: (hash: Hex) => void;
  /** Injected only by tests; defaults to viem's recoverTypedDataAddress. */
  readonly recoverSigner?: (args: PaymentPlan["typedData"] & { signature: Hex }) => Promise<Address>;
}

/**
 * Pays one invoice, from an explicit click only. Refuses before signing on the wrong account, an
 * authorization near expiry, or a failed check from `checkBeforeSigning`; the wallet must be on the app's
 * chain (guarded.ts). The signature must recover to the payer. After the transaction, our RPC must show
 * the invoice as paid.
 */
export async function payInvoice(deps: PayDeps): Promise<TransactionReceipt> {
  const { session, rpc, lacre, token, plan, onSubmitted } = deps;
  const recover = deps.recoverSigner ?? ((args) => recoverTypedDataAddress(args as Parameters<typeof recoverTypedDataAddress>[0]));
  if (!sameAddress(session.account, plan.payer)) throw new PayError("WRONG_ACCOUNT");
  const { timestamp } = await rpc.getBlock();
  if (timestamp + PLAN_MARGIN_SECONDS >= plan.validBefore) throw new PayError("PLAN_EXPIRED");
  await checkBeforeSigning({ rpc, lacre, token, payer: plan.payer, invoiceId: plan.invoiceId, amount: plan.amount });

  const signature = await signTypedData(session, plan.typedData as Parameters<typeof signTypedData>[1]);
  const signer = await recover({ ...plan.typedData, signature });
  if (!sameAddress(signer, plan.payer)) throw new PayError("WRONG_SIGNER");
  const { r, s, v, yParity } = parseSignature(signature);
  const recoveryId = v !== undefined ? Number(v) : (yParity ?? 0) + 27;

  const receipt = await sendLegacyTransaction(
    session,
    {
      to: lacre,
      data: encodeFunctionData({
        abi: lacreAbi,
        functionName: "payWithAuthorization",
        args: [plan.invoiceId, 0n, plan.validBefore, recoveryId < 27 ? recoveryId + 27 : recoveryId, r, s],
      }),
    },
    { onSubmitted },
  );
  const after = await rpc.readContract({ address: lacre, abi: lacreAbi, functionName: "invoiceOf", args: [plan.invoiceId] });
  if (after.status !== LACRE_INVOICE_STATUS.paid) throw new PayError("PAYMENT_NOT_CONFIRMED");
  assertPaidAsShown(receipt, lacre, plan);
  return receipt;
}
