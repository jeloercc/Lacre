// lacre_pay_invoice (decision C, docs/plans/step-7-agent.md). The model passes only an invoice id;
// everything else comes from contract storage. In this order: read the invoice on our RPC, refuse unless
// the agent is its payer, verify the merchant's signature and decrypt with the agent's X-Wing key (one
// use, zeroed), check the strict text schema, check the mandate as the contract will, check balances,
// sign the EIP-3009 authorization and send the payment through cast, and confirm on our RPC.
//
// The result holds only the fields in PAY_RESULT_KEYS. The decrypted description, raw errors, keys and
// paths never leave this module. One payment at a time.
import {
  BaseError,
  ContractFunctionRevertedError,
  HttpRequestError,
  TimeoutError,
  WaitForTransactionReceiptTimeoutError,
  encodeFunctionData,
  formatUnits,
  hexToBytes,
  isAddressEqual,
  parseSignature,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import {
  LACRE_INVOICE_STATUS,
  LacreInvoiceError,
  PAY_GAS_LIMIT,
  PayError,
  TUSD8_DECIMALS,
  assertPaidAsShown,
  checkBeforeSigning,
  lacreAbi,
  lacreRegistry,
  onChainInvoice,
  parseInvoiceIdParam,
  preparePayment,
  readLacreInvoice,
  type LacreInvoiceRecord,
  type PaymentPlan,
} from "@aevum-kit/aevum";
import { LacreCryptoError, decodeInvoiceText, open, type KeyRegistryReader, type SecretKey } from "@lacre/crypto";
import type { AgentConfig } from "./config.ts";
import { AgentSetupError } from "./files.ts";
import type { AgentSigner } from "./signer.ts";

export type RefusalReason =
  | "INVALID_ID"
  | "NOT_FOUND"
  | "NOT_ADDRESSED_TO_AGENT"
  | "NOT_OPEN"
  | "INVOICE_INVALID"
  | "MERCHANT_KEY_REVOKED"
  | "AGENT_KEY_UNAVAILABLE"
  | "NO_MANDATE"
  | "MANDATE_REVOKED"
  | "MANDATE_EXPIRED"
  | "MERCHANT_NOT_ALLOWED"
  | "OVER_INVOICE_CAP"
  | "OVER_DAILY_CAP"
  | "INSUFFICIENT_TUSD8"
  | "INSUFFICIENT_GAS"
  | "GAS_PRICE_TOO_HIGH"
  | "CONTRACT_REFUSED"
  | "RPC_UNAVAILABLE"
  | "SIGNING_FAILED"
  | "NOT_CONFIRMED"
  | "PAYMENT_MISMATCH"
  | "INTERNAL_ERROR";

export interface PayResult {
  readonly outcome: "paid" | "refused";
  readonly invoiceId: Hex | null;
  readonly merchant: Address | null;
  readonly amount: { readonly units: string; readonly tusd8: string } | null;
  readonly dueDate: string | null;
  readonly reason: RefusalReason | null;
  readonly transactionHash: Hex | null;
  readonly explorerUrl: string | null;
}

export const PAY_RESULT_KEYS: readonly (keyof PayResult)[] = Object.freeze([
  "outcome",
  "invoiceId",
  "merchant",
  "amount",
  "dueDate",
  "reason",
  "transactionHash",
  "explorerUrl",
]);

export interface PayHandlerDeps {
  readonly config: AgentConfig;
  readonly rpc: PublicClient;
  readonly signer: AgentSigner;
  /** Lends the agent's X-Wing secret key for one use and zeroes it after. */
  readonly withXwingSecret: <T>(use: (key: SecretKey<"x-wing">) => Promise<T>) => Promise<T>;
  readonly receiptTimeoutMs?: number;
}

export const RECEIPT_TIMEOUT_MS = 120_000;

/**
 * The highest gas price the agent will pay (security review M2). Measured on Aevum on 2026-12-01:
 * eth_gasPrice 1 gwei on every reading (base fee 7 wei). The cap is 10x that: at PAY_GAS_LIMIT
 * (250,000) one payment costs at most 0.0025 tQDAY, whatever the RPC claims. See agent/README.md.
 */
export const MAX_GAS_PRICE = 10_000_000_000n;

/** Contract custom errors that a pre-send simulation can surface, as refusal reasons. */
const REVERT_REASONS: Readonly<Record<string, RefusalReason>> = {
  AgentRevoked: "MANDATE_REVOKED",
  NoMandate: "NO_MANDATE",
  MandateExpired: "MANDATE_EXPIRED",
  MerchantNotAllowed: "MERCHANT_NOT_ALLOWED",
  OverInvoiceCap: "OVER_INVOICE_CAP",
  OverDailyCap: "OVER_DAILY_CAP",
  AlreadyPaid: "NOT_OPEN",
  AlreadyCancelled: "NOT_OPEN",
  InvoiceKeyRevoked: "MERCHANT_KEY_REVOKED",
};

const PAY_ERRORS: Partial<Record<string, RefusalReason>> = {
  INVALID_ID: "INVALID_ID",
  INVOICE_NOT_FOUND: "NOT_FOUND",
  INVOICE_NOT_OPEN: "NOT_OPEN",
  INVOICE_INVALID: "INVOICE_INVALID",
  INSUFFICIENT_TUSD8: "INSUFFICIENT_TUSD8",
  INSUFFICIENT_GAS: "INSUFFICIENT_GAS",
  DOMAIN_MISMATCH: "PAYMENT_MISMATCH",
  NONCE_MISMATCH: "PAYMENT_MISMATCH",
  PAYMENT_MISMATCH: "PAYMENT_MISMATCH",
  PAYMENT_NOT_CONFIRMED: "NOT_CONFIRMED",
};

/** A refusal that stops the flow; carries what is already known and safe to return. */
class Refusal extends Error {
  readonly reason: RefusalReason;
  readonly transactionHash: Hex | null;
  constructor(reason: RefusalReason, transactionHash: Hex | null = null) {
    super(reason);
    this.reason = reason;
    this.transactionHash = transactionHash;
  }
}

function reasonFor(error: unknown): RefusalReason {
  if (error instanceof Refusal) return error.reason;
  if (error instanceof PayError) return PAY_ERRORS[error.code] ?? "INTERNAL_ERROR";
  if (error instanceof BaseError) {
    const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (reverted instanceof ContractFunctionRevertedError) {
      return REVERT_REASONS[reverted.data?.errorName ?? ""] ?? "CONTRACT_REFUSED";
    }
    if (error.walk((e) => e instanceof HttpRequestError || e instanceof TimeoutError)) return "RPC_UNAVAILABLE";
  }
  return "INTERNAL_ERROR";
}

/** The strict input: exactly `{ invoiceId }`, 0x plus 64 hex characters. */
function parseInput(input: unknown): Hex {
  if (input === null || typeof input !== "object" || Array.isArray(input)) throw new Refusal("INVALID_ID");
  const keys = Object.keys(input);
  if (keys.length !== 1 || keys[0] !== "invoiceId") throw new Refusal("INVALID_ID");
  const value = (input as { invoiceId: unknown }).invoiceId;
  try {
    return parseInvoiceIdParam(typeof value === "string" ? value : null);
  } catch {
    throw new Refusal("INVALID_ID");
  }
}

async function readInvoice(deps: PayHandlerDeps, id: Hex): Promise<LacreInvoiceRecord> {
  try {
    return await readLacreInvoice(deps.rpc, deps.config.lacre, id);
  } catch (error: unknown) {
    if (error instanceof LacreInvoiceError) {
      throw new Refusal(error.code === "UNKNOWN_INVOICE" ? "NOT_FOUND" : error.code === "INVALID_ID" ? "INVALID_ID" : "INVOICE_INVALID");
    }
    throw error;
  }
}

/**
 * Verifies and decrypts; returns only the due date. The plaintext is zeroed before returning.
 * The merchant's registry key is read first (security review L4), so the X-Wing secret is not held
 * across RPC calls; open() still checks that the record is for this merchant and version.
 */
async function openDueDate(deps: PayHandlerDeps, record: LacreInvoiceRecord): Promise<string> {
  const invoice = onChainInvoice(record);
  let merchantKey: Awaited<ReturnType<KeyRegistryReader["signingKey"]>>;
  try {
    merchantKey = await lacreRegistry(deps.rpc, deps.config.lacre).signingKey(invoice.merchant, invoice.signingKeyVersion);
  } catch (error: unknown) {
    if (error instanceof LacreCryptoError) throw new Refusal(error.code === "KEY_REVOKED" ? "MERCHANT_KEY_REVOKED" : "INVOICE_INVALID");
    throw error;
  }
  const prefetched: KeyRegistryReader = { signingKey: async () => merchantKey };
  let plaintext: Uint8Array;
  try {
    plaintext = await deps.withXwingSecret((secret) =>
      open({
        chainId: BigInt(deps.config.chainId),
        contract: deps.config.lacre,
        invoice,
        ciphertext: hexToBytes(record.ciphertext),
        signature: hexToBytes(record.signature),
        registry: prefetched,
        payerSecretKey: secret,
      }),
    );
  } catch (error: unknown) {
    if (error instanceof LacreCryptoError) throw new Refusal(error.code === "KEY_REVOKED" ? "MERCHANT_KEY_REVOKED" : "INVOICE_INVALID");
    if (error instanceof AgentSetupError) throw new Refusal("AGENT_KEY_UNAVAILABLE");
    throw error;
  }
  try {
    return decodeInvoiceText(plaintext).dueDate;
  } catch {
    throw new Refusal("INVOICE_INVALID");
  } finally {
    plaintext.fill(0);
  }
}

/** The mandate as the contract will enforce it (LacreMandates._enforceMandate), checked before signing. */
async function checkMandate(deps: PayHandlerDeps, record: LacreInvoiceRecord): Promise<void> {
  const { rpc, config } = deps;
  const read = <T>(functionName: string, args: readonly unknown[]): Promise<T> =>
    rpc.readContract({ address: config.lacre, abi: lacreAbi, functionName: functionName as never, args: args as never }) as Promise<T>;
  const agent = await read<{ owner: Address; hasMandate: boolean; revoked: boolean }>("agentOf", [config.account]);
  if (isAddressEqual(agent.owner, "0x0000000000000000000000000000000000000000")) throw new Refusal("NO_MANDATE");
  if (agent.revoked) throw new Refusal("MANDATE_REVOKED");
  if (!agent.hasMandate) throw new Refusal("NO_MANDATE");
  const [mandate, allowed, spent, block] = await Promise.all([
    read<{ perInvoiceCap: bigint; dailyCap: bigint; expiresAt: bigint }>("mandateOf", [config.account]),
    read<boolean>("isMerchantAllowed", [config.account, record.merchant]),
    read<bigint>("spentToday", [config.account]),
    rpc.getBlock(),
  ]);
  if (block.timestamp >= mandate.expiresAt) throw new Refusal("MANDATE_EXPIRED");
  if (!allowed) throw new Refusal("MERCHANT_NOT_ALLOWED");
  if (record.amount > mandate.perInvoiceCap) throw new Refusal("OVER_INVOICE_CAP");
  if (spent + record.amount > mandate.dailyCap) throw new Refusal("OVER_DAILY_CAP");
}

function payArgs(plan: PaymentPlan, signature: Hex) {
  const { r, s, v, yParity } = parseSignature(signature);
  const recoveryId = v !== undefined ? Number(v) : (yParity ?? 0) + 27;
  return [plan.invoiceId, 0n, plan.validBefore, recoveryId < 27 ? recoveryId + 27 : recoveryId, r, s] as const;
}

/**
 * One gas price for the whole payment (security review M2): at most MAX_GAS_PRICE, and the agent's
 * tQDAY must cover it at PAY_GAS_LIMIT. The same price is then sent.
 */
async function gasPriceToUse(deps: PayHandlerDeps): Promise<bigint> {
  const [gasPrice, balance] = await Promise.all([deps.rpc.getGasPrice(), deps.rpc.getBalance({ address: deps.config.account })]);
  if (gasPrice <= 0n || gasPrice > MAX_GAS_PRICE) throw new Refusal("GAS_PRICE_TOO_HIGH");
  if (balance < gasPrice * PAY_GAS_LIMIT) throw new Refusal("INSUFFICIENT_GAS");
  return gasPrice;
}

/**
 * After a failed send (security review M3): cast may have broadcast before failing. If the invoice now
 * shows as paid, or the agent's pending nonce moved, report NOT_CONFIRMED instead of "nothing sent".
 */
async function sendFailure(deps: PayHandlerDeps, invoiceId: Hex, nonceBefore: number): Promise<Refusal> {
  try {
    const [invoice, nonce] = await Promise.all([
      deps.rpc.readContract({ address: deps.config.lacre, abi: lacreAbi, functionName: "invoiceOf", args: [invoiceId] }),
      deps.rpc.getTransactionCount({ address: deps.config.account, blockTag: "pending" }),
    ]);
    if (invoice.status !== LACRE_INVOICE_STATUS.open || nonce !== nonceBefore) return new Refusal("NOT_CONFIRMED");
    return new Refusal("SIGNING_FAILED");
  } catch {
    return new Refusal("NOT_CONFIRMED");
  }
}

/** Signs, simulates, sends through cast, and confirms on our RPC. Returns the transaction hash. */
async function signAndSend(deps: PayHandlerDeps, plan: PaymentPlan, gasPrice: bigint): Promise<Hex> {
  const { rpc, config, signer } = deps;
  let signature: Hex;
  try {
    signature = await signer.signTypedData(plan.typedData);
  } catch {
    throw new Refusal("SIGNING_FAILED");
  }
  const args = payArgs(plan, signature);
  // A revert here (e.g. the mandate changed since the checks above) costs nothing and sends nothing;
  // the Lacre ABI decodes the contract's custom error into a refusal reason.
  await rpc.simulateContract({ account: config.account, address: config.lacre, abi: lacreAbi, functionName: "payWithAuthorization", args, gas: PAY_GAS_LIMIT });
  const data = encodeFunctionData({ abi: lacreAbi, functionName: "payWithAuthorization", args });
  const nonceBefore = await rpc.getTransactionCount({ address: config.account, blockTag: "pending" });
  let hash: Hex;
  try {
    hash = await signer.sendLegacy({ rpcUrl: config.rpcUrl, chainId: config.chainId, to: config.lacre, data, gasLimit: PAY_GAS_LIMIT, gasPrice });
  } catch {
    throw await sendFailure(deps, plan.invoiceId, nonceBefore);
  }
  let receipt;
  try {
    receipt = await rpc.waitForTransactionReceipt({ hash, timeout: deps.receiptTimeoutMs ?? RECEIPT_TIMEOUT_MS });
  } catch (error: unknown) {
    if (error instanceof WaitForTransactionReceiptTimeoutError) throw new Refusal("NOT_CONFIRMED", hash);
    throw new Refusal("RPC_UNAVAILABLE", hash);
  }
  if (receipt.status !== "success" || !isAddressEqual(receipt.from, config.account)) throw new Refusal("NOT_CONFIRMED", hash);
  const after = await rpc.readContract({ address: config.lacre, abi: lacreAbi, functionName: "invoiceOf", args: [plan.invoiceId] });
  if (after.status !== LACRE_INVOICE_STATUS.paid) throw new Refusal("NOT_CONFIRMED", hash);
  try {
    assertPaidAsShown(receipt, config.lacre, plan);
  } catch {
    throw new Refusal("PAYMENT_MISMATCH", hash);
  }
  return hash;
}

interface Known {
  invoiceId: Hex | null;
  merchant: Address | null;
  amount: PayResult["amount"];
  dueDate: string | null;
}

async function payOnce(deps: PayHandlerDeps, input: unknown, known: Known): Promise<Hex> {
  const { rpc, config } = deps;
  const id = parseInput(input);
  known.invoiceId = id;
  const record = await readInvoice(deps, id);
  known.merchant = record.merchant;
  known.amount = { units: record.amount.toString(), tusd8: formatUnits(record.amount, TUSD8_DECIMALS) };
  if (!isAddressEqual(record.payer, config.account)) throw new Refusal("NOT_ADDRESSED_TO_AGENT");
  if (record.status !== LACRE_INVOICE_STATUS.open) throw new Refusal("NOT_OPEN");
  // Storage-only checks before any decryption (security review L1): an attacker's invoice costs no
  // decryption, and its text never reaches a refusal.
  await checkMandate(deps, record);
  known.dueDate = await openDueDate(deps, record);
  await checkBeforeSigning({ rpc, lacre: config.lacre, token: config.tusd8, payer: config.account, invoiceId: id, amount: record.amount });
  const gasPrice = await gasPriceToUse(deps);
  const plan = await preparePayment({ rpc, lacre: config.lacre, token: config.tusd8, chainId: BigInt(config.chainId), record });
  return signAndSend(deps, plan, gasPrice);
}

/** Builds the tool's handler. Calls are queued: one payment at a time. */
export function createPayHandler(deps: PayHandlerDeps): (input: unknown) => Promise<PayResult> {
  let queue: Promise<unknown> = Promise.resolve();
  const run = async (input: unknown): Promise<PayResult> => {
    const known: Known = { invoiceId: null, merchant: null, amount: null, dueDate: null };
    try {
      const hash = await payOnce(deps, input, known);
      return Object.freeze({
        outcome: "paid",
        ...known,
        reason: null,
        transactionHash: hash,
        explorerUrl: deps.config.explorerUrl ? `${deps.config.explorerUrl}/tx/${hash}` : null,
      });
    } catch (error: unknown) {
      const reason = reasonFor(error);
      const hash = error instanceof Refusal ? error.transactionHash : null;
      process.stderr.write(`lacre-mcp: refused ${reason}${hash ? ` ${hash}` : ""}\n`);
      return Object.freeze({
        outcome: "refused",
        ...known,
        reason,
        transactionHash: hash,
        explorerUrl: hash && deps.config.explorerUrl ? `${deps.config.explorerUrl}/tx/${hash}` : null,
      });
    }
  };
  return (input: unknown) => {
    const next = queue.then(() => run(input));
    queue = next.catch(() => undefined);
    return next;
  };
}
