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
import {
  PLAN_MARGIN_SECONDS,
  PayError,
  assertPaidAsShown,
  checkBeforeSigning,
  type PayReadClient,
  type PaymentPlan,
} from "@aevum-kit/aevum";
import { LacreCryptoError, open, type SecretKey } from "@lacre/crypto";
import { keysForScope } from "../keys/flow.ts";
import { VaultError } from "../vault/errors.ts";
import type { Vault } from "../vault/vault.ts";
import { sendLegacyTransaction, signTypedData, type WalletSession } from "../wallet/guarded.ts";
import { decodeInvoiceText, type InvoiceText } from "./text.ts";

// Shared with the agent (packages/aevum/src/lacre-pay.ts).
export {
  AUTHORIZATION_SECONDS,
  PAY_GAS_LIMIT,
  PLAN_MARGIN_SECONDS,
  PayError,
  checkBeforeSigning,
  parseInvoiceIdParam,
  preparePayment,
  type PayErrorCode,
  type PaymentPlan,
} from "@aevum-kit/aevum";

const sameAddress = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
type ReadClient = PayReadClient;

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
