// The chain-only steps of paying a Lacre invoice, shared by the web app and the agent: the /pay id
// check, the EIP-3009 authorization plan (domain checked against DOMAIN_SEPARATOR(), nonce from the
// contract), the checks right before signing, and the receipt's InvoicePaid check. Signing and sending
// are left to the caller (the browser wallet, or cast for the agent).
import {
  domainSeparator,
  encodeAbiParameters,
  keccak256,
  parseAbi,
  parseEventLogs,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import { erc20Abi, tusd8Domain } from "./contracts.ts";
import { receiveWithAuthorizationTypes } from "./eip3009.ts";
import { lacreAbi } from "./lacre.ts";
import { LACRE_INVOICE_STATUS, type LacreInvoiceRecord } from "./lacre-invoice.ts";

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

export type PayReadClient = Pick<PublicClient, "readContract" | "getContractEvents" | "getBlock" | "getBalance" | "getGasPrice">;

/** Addition F: the `id` query parameter must be exactly 32 bytes of hex. Returned in lowercase. */
export function parseInvoiceIdParam(value: string | null | undefined): Hex {
  if (typeof value !== "string" || !ID.test(value)) throw new PayError("INVALID_ID");
  return value.toLowerCase() as Hex;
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
export function assertPaidAsShown(receipt: TransactionReceipt, lacre: Address, plan: PaymentPlan): void {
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
export function authorizationNonce(lacre: Address, id: Hex): Hex {
  return keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [lacre, id]));
}

/**
 * The authorization for exactly the on-chain amount, to Lacre, valid from now (chain time) for
 * AUTHORIZATION_SECONDS. The nonce is computed here and must equal the contract's; the EIP-712 domain
 * must hash to the token's own DOMAIN_SEPARATOR(), both read on our RPC.
 */
export async function preparePayment(deps: {
  readonly rpc: PayReadClient;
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
  readonly rpc: PayReadClient;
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

