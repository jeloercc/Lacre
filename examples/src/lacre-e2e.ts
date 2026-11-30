/**
 * Lacre end to end, the way the app will do it:
 *   1. merchant and customer publish their post-quantum keys to the registry;
 *   2. the merchant seals (pads, encrypts, signs) an invoice and publishes it;
 *   3. the customer reads it back from the event, verifies the signature and decrypts it;
 *   4. the customer signs an EIP-3009 ReceiveWithAuthorization and submits the payment themselves;
 *   5. the post-quantum keys this run published are revoked, because their secrets live only in memory.
 *
 *   make e2e-fork LACRE=0x...    # throwaway keystores, created and deleted by the Makefile
 *   make e2e-aevum LACRE=0x... MERCHANT_ADDRESS=0x... CUSTOMER_ADDRESS=0x...   # user only
 *
 * Every EVM signature and transaction goes through Foundry's `cast` with a keystore (see ./cast.ts):
 * private keys never enter this process or its environment. On Aevum, cast asks for each keystore's
 * password on the terminal. Amount: 0.01 tUSD8.
 */
import {
  encodeFunctionData,
  hexToBytes,
  recoverTypedDataAddress,
  stringToHex,
  toHex,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
} from "viem";
import {
  AEVUM_FORK_CHAIN_ID,
  aevumTestnet,
  erc20Abi,
  LACRE_KEY_KIND,
  lacreAbi,
  lacreRegistry,
  readLacreKey,
  receiveWithAuthorizationTypes,
  TUSD8_ADDRESS,
  tusd8Domain,
  txUrl,
  type LacreKeyKind,
} from "@aevum-kit/aevum";
import {
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  open,
  parseEncryptionPublicKey,
  randomSalt,
  seal,
  serializePublicKey,
  type SecretKey,
} from "@lacre/crypto";
import { accountSigner, castSend, castSignTypedData, keystoreFileSigner, type CastSigner } from "./cast";
import { connect, required, requiredAddress } from "./env";

const AMOUNT = 10_000n; // 0.01 tUSD8 (6 decimals)
const AUTHORIZATION_SECONDS = 600n; // well under the contract's 1-hour maximum
const STATUS_PAID = 2;
const INVOICE_TEXT = JSON.stringify({
  items: [{ description: "Lacre end-to-end test", quantity: 1, unitPrice: "0.01 tUSD8" }],
  due: "2026-12-31",
});
const EIP712_DOMAIN_TYPE = [
  { name: "name", type: "string" },
  { name: "version", type: "string" },
  { name: "chainId", type: "uint256" },
  { name: "verifyingContract", type: "address" },
] as const;

interface Step {
  readonly label: string;
  readonly hash: Hex;
  readonly gasUsed: bigint;
}

/** A post-quantum key version this run published; revoked at the end of the run. */
interface PublishedKey {
  readonly owner: CastSigner;
  readonly kind: LacreKeyKind;
  readonly version: number;
  readonly label: string;
}

interface Context {
  readonly client: PublicClient;
  readonly chain: Chain;
  readonly rpcUrl: string;
  readonly lacre: Address;
  readonly steps: Step[];
}

async function main(): Promise<void> {
  const { client, chain, rpcUrl } = await connect();
  if (chain.id !== aevumTestnet.id && chain.id !== AEVUM_FORK_CHAIN_ID) {
    throw new Error(`Chain ${chain.id} is neither Aevum testnet (44005) nor make fork (440050).`);
  }
  const ctx: Context = { client: client as PublicClient, chain, rpcUrl, lacre: requiredAddress("LACRE_ADDRESS"), steps: [] };
  const merchant = loadSigner("MERCHANT", "merchant", chain.id);
  const customer = loadSigner("CUSTOMER", "customer", chain.id);
  console.log(`${chain.name} (chain ${chain.id}), Lacre at ${ctx.lacre}`);
  console.log(`merchant ${merchant.address}\ncustomer ${customer.address}`);

  const published: PublishedKey[] = [];
  let failed = false;
  try {
    await runFlow(ctx, merchant, customer, published);
  } catch (error: unknown) {
    failed = true;
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    const revokeFailed = await revokePublished(ctx, published);
    await printSummary(ctx);
    if (failed || revokeFailed) process.exit(1);
  }
}

async function runFlow(ctx: Context, merchant: CastSigner, customer: CastSigner, published: PublishedKey[]): Promise<void> {
  const merchantKeys = await generateSigningKeyPair();
  const customerKeys = await generateEncryptionKeyPair();
  published.push(await publishKey(ctx, merchant, LACRE_KEY_KIND.signing, serializePublicKey(merchantKeys.publicKey), "merchant ML-DSA-65 key"));
  published.push(await publishKey(ctx, customer, LACRE_KEY_KIND.encryption, serializePublicKey(customerKeys.publicKey), "customer X-Wing key"));

  const invoiceId = await createInvoice(ctx, merchant, customer.address, merchantKeys.secretKey);
  const plaintext = await readAndOpen(ctx, invoiceId, customerKeys.secretKey);
  if (plaintext !== INVOICE_TEXT) throw new Error("Decrypted invoice does not match what the merchant sealed.");
  console.log(`✓ invoice opened: signature valid, ${plaintext.length} bytes decrypted and matching`);

  const merchantBefore = await balanceOf(ctx, merchant.address);
  await pay(ctx, customer, invoiceId);
  await verifyPaid(ctx, invoiceId, merchant.address, merchantBefore);
}

// ---------- signers ----------

/**
 * `<ROLE>_ADDRESS` plus either `<ROLE>_ACCOUNT` (a keystore name in Foundry's keystore folder; cast
 * prompts for its password) or, on `make fork` only, `<ROLE>_KEYSTORE` with `KEYSTORE_PASSWORD_FILE`.
 */
function loadSigner(role: "MERCHANT" | "CUSTOMER", label: string, chainId: number): CastSigner {
  const address = requiredAddress(`${role}_ADDRESS`);
  const account = process.env[`${role}_ACCOUNT`]?.trim();
  const keystore = process.env[`${role}_KEYSTORE`]?.trim();
  if (account && keystore) throw new Error(`Set ${role}_ACCOUNT or ${role}_KEYSTORE, not both.`);
  if (account) return accountSigner(label, address, account);
  if (!keystore) throw new Error(`Set ${role}_ACCOUNT to the name of a Foundry keystore.`);
  if (chainId !== AEVUM_FORK_CHAIN_ID) {
    throw new Error(`${role}_KEYSTORE with a password file is only for make fork. On Aevum use ${role}_ACCOUNT.`);
  }
  return keystoreFileSigner(label, address, keystore, required("KEYSTORE_PASSWORD_FILE"));
}

// ---------- transactions ----------

/** Simulates first (a bad call fails here, before any password prompt), then sends with cast. */
async function send(ctx: Context, signer: CastSigner, label: string, data: Hex): Promise<void> {
  await ctx.client.call({ account: signer.address, to: ctx.lacre, data });
  console.log(`→ ${label}: cast will ask for the ${signer.label} keystore password if it needs one`);
  const receipt = castSend(ctx.rpcUrl, signer, ctx.lacre, data);
  if (!receipt.success) throw new Error(`${label} reverted (${receipt.hash})`);
  ctx.steps.push({ label, hash: receipt.hash, gasUsed: receipt.gasUsed });
  console.log(`✓ ${label}: ${receipt.gasUsed} gas, block ${receipt.blockNumber}`);
}

async function publishKey(
  ctx: Context,
  owner: CastSigner,
  kind: LacreKeyKind,
  serialized: string,
  label: string,
): Promise<PublishedKey> {
  const data = encodeFunctionData({ abi: lacreAbi, functionName: "publishKey", args: [kind, stringToHex(serialized)] });
  await send(ctx, owner, `publish ${label}`, data);
  const [version] = await ctx.client.readContract({
    address: ctx.lacre,
    abi: lacreAbi,
    functionName: "activeKey",
    args: [owner.address, kind],
  });
  return { owner, kind, version, label };
}

async function createInvoice(
  ctx: Context,
  merchant: CastSigner,
  payer: Address,
  merchantSecret: SecretKey<"ml-dsa-65">,
): Promise<Hex> {
  const payerKey = await readLacreKey(ctx.client, ctx.lacre, payer, LACRE_KEY_KIND.encryption);
  if (payerKey.revoked) throw new Error("The payer's active encryption key is revoked.");
  const salt = randomSalt();
  const sealed = await seal({
    plaintext: new TextEncoder().encode(INVOICE_TEXT),
    chainId: BigInt(ctx.chain.id),
    contract: ctx.lacre,
    merchant: merchant.address,
    salt,
    payer,
    amount: AMOUNT,
    payerEncryptionKey: parseEncryptionPublicKey(payerKey.serialized, payerKey.keyHash),
    merchantSigningKey: merchantSecret,
  });
  console.log(`sealed: ${sealed.ciphertext.length}-byte ciphertext, ${sealed.signature.length}-byte signature`);
  const data = encodeFunctionData({
    abi: lacreAbi,
    functionName: "createInvoice",
    args: [salt, payer, AMOUNT, toHex(sealed.ciphertext), toHex(sealed.signature)],
  });
  await send(ctx, merchant, "create invoice", data);
  return sealed.invoiceId;
}

/** Revokes every key version this run published, each by its owner. Returns true if any failed. */
async function revokePublished(ctx: Context, published: readonly PublishedKey[]): Promise<boolean> {
  let anyFailed = false;
  for (const key of published) {
    const data = encodeFunctionData({ abi: lacreAbi, functionName: "revokeKey", args: [key.kind, key.version] });
    try {
      await send(ctx, key.owner, `revoke ${key.label} v${key.version}`, data);
    } catch (error: unknown) {
      anyFailed = true;
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`✗ could not revoke ${key.label} v${key.version} of ${key.owner.address}: ${reason}`);
      console.error(`  Its secret is gone. Revoke it by hand: cast send ${ctx.lacre} "revokeKey(uint8,uint24)" ${key.kind} ${key.version} --legacy ...`);
    }
  }
  return anyFailed;
}

// ---------- reading back from the chain ----------

/** Reads the invoice and its event, then lets `open` fetch and check the merchant key itself. */
async function readAndOpen(ctx: Context, invoiceId: Hex, customerSecret: SecretKey<"x-wing">): Promise<string> {
  const read = { address: ctx.lacre, abi: lacreAbi } as const;
  const invoice = await ctx.client.readContract({ ...read, functionName: "invoiceOf", args: [invoiceId] });
  const [event] = await ctx.client.getContractEvents({
    ...read,
    eventName: "InvoiceCreated",
    args: { id: invoiceId },
    fromBlock: invoice.createdBlock,
    toBlock: invoice.createdBlock,
  });
  if (!event?.args.ciphertext || !event.args.signature) throw new Error("InvoiceCreated event not found");
  const bytes = await open({
    chainId: BigInt(ctx.chain.id),
    contract: ctx.lacre,
    invoice: {
      invoiceId,
      merchant: invoice.merchant,
      payer: invoice.payer,
      amount: invoice.amount,
      signingKeyVersion: invoice.signingKeyVersion,
      ciphertextHash: invoice.ciphertextHash,
    },
    ciphertext: hexToBytes(event.args.ciphertext),
    signature: hexToBytes(event.args.signature),
    registry: lacreRegistry(ctx.client, ctx.lacre),
    payerSecretKey: customerSecret,
  });
  return new TextDecoder().decode(bytes);
}

// ---------- payment ----------

async function pay(ctx: Context, customer: CastSigner, invoiceId: Hex): Promise<void> {
  const nonce = await ctx.client.readContract({
    address: ctx.lacre,
    abi: lacreAbi,
    functionName: "authorizationNonce",
    args: [invoiceId],
  });
  // Chain time, not the local clock: the contract checks validBefore against block.timestamp.
  const { timestamp } = await ctx.client.getBlock();
  const typedData = {
    domain: tusd8Domain(ctx.chain.id, TUSD8_ADDRESS),
    types: receiveWithAuthorizationTypes,
    primaryType: "ReceiveWithAuthorization" as const,
    message: { from: customer.address, to: ctx.lacre, value: AMOUNT, validAfter: 0n, validBefore: timestamp + AUTHORIZATION_SECONDS, nonce },
  };
  console.log(`→ sign the EIP-3009 authorization: cast will ask for the customer keystore password if it needs one`);
  const signature = castSignTypedData(customer, { ...typedData, types: { EIP712Domain: EIP712_DOMAIN_TYPE, ...typedData.types } });
  // Defense in depth: the signature must recover to the customer for exactly this typed data.
  const signer = await recoverTypedDataAddress({ ...typedData, signature });
  if (signer.toLowerCase() !== customer.address.toLowerCase()) {
    throw new Error(`Authorization was signed by ${signer}, expected ${customer.address}`);
  }
  const v = Number.parseInt(signature.slice(130, 132), 16);
  const r = `0x${signature.slice(2, 66)}` as Hex;
  const s = `0x${signature.slice(66, 130)}` as Hex;
  const data = encodeFunctionData({
    abi: lacreAbi,
    functionName: "payWithAuthorization",
    args: [invoiceId, 0n, typedData.message.validBefore, v < 27 ? v + 27 : v, r, s],
  });
  await send(ctx, customer, "pay invoice (customer submits)", data);
}

async function balanceOf(ctx: Context, account: Address): Promise<bigint> {
  return ctx.client.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [account] });
}

async function verifyPaid(ctx: Context, invoiceId: Hex, merchant: Address, merchantBefore: bigint): Promise<void> {
  const invoice = await ctx.client.readContract({
    address: ctx.lacre,
    abi: lacreAbi,
    functionName: "invoiceOf",
    args: [invoiceId],
  });
  if (invoice.status !== STATUS_PAID) throw new Error(`Invoice status is ${invoice.status}, expected Paid`);
  const received = (await balanceOf(ctx, merchant)) - merchantBefore;
  if (received !== AMOUNT) throw new Error(`Merchant received ${received}, expected ${AMOUNT}`);
  const held = await balanceOf(ctx, ctx.lacre);
  if (held !== 0n) throw new Error(`Lacre holds ${held} tUSD8; it must hold nothing`);
  console.log(`✓ paid: merchant received ${AMOUNT} base units (0.01 tUSD8), Lacre holds 0`);
}

async function printSummary(ctx: Context): Promise<void> {
  if (ctx.steps.length === 0) return;
  const { gasLimit } = await ctx.client.getBlock();
  const create = ctx.steps.find((step) => step.label === "create invoice");
  console.log("\nTransactions:");
  for (const step of ctx.steps) {
    const where = ctx.chain.id === aevumTestnet.id ? txUrl(step.hash) : step.hash;
    console.log(`  ${step.label.padEnd(40)} ${String(step.gasUsed).padStart(9)} gas  ${where}`);
  }
  if (create) {
    const share = (Number(create.gasUsed) / Number(gasLimit)) * 100;
    console.log(`\ncreate invoice used ${create.gasUsed} of the ${gasLimit} block gas limit (${share.toFixed(2)}%).`);
  }
}

main().catch((error: unknown) => {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
