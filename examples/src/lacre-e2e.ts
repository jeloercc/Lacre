/**
 * Lacre end to end, the way the app will do it:
 *   1. merchant and customer publish their post-quantum keys to the registry;
 *   2. the merchant seals (pads, encrypts, signs) an invoice and publishes it;
 *   3. the customer reads it back from the event, verifies the signature and decrypts it;
 *   4. the customer signs an EIP-3009 ReceiveWithAuthorization and submits the payment themselves.
 *
 *   make e2e-fork LACRE=0x...      # local fork: throwaway wallets, funded here, never printed
 *   # Aevum testnet (user only): RPC_URL=https://rpc-test.qday.info LACRE_ADDRESS=0x... \
 *   #   MERCHANT_KEY=... CUSTOMER_KEY=... pnpm example lacre-e2e
 *
 * Amount: 0.01 tUSD8. Secrets are read from the environment (or generated in memory on the fork)
 * and are never printed.
 */
import {
  createTestClient,
  createWalletClient,
  hexToBytes,
  hexToString,
  http,
  parseAbi,
  parseSignature,
  stringToHex,
  toHex,
  walletActions,
  type Address,
  type Chain,
  type Hex,
  type LocalAccount,
  type PublicClient,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  AEVUM_FORK_CHAIN_ID,
  aevumTestnet,
  erc20Abi,
  lacreAbi,
  receiveWithAuthorizationTypes,
  TUSD8_ADDRESS,
  tusd8Domain,
  txUrl,
} from "@aevum-kit/aevum";
import {
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  open,
  parseEncryptionPublicKey,
  parseSigningPublicKey,
  randomSalt,
  seal,
  serializePublicKey,
  type SecretKey,
} from "@lacre/crypto";
import { connect, requiredAddress, requiredKey } from "./env";

const AMOUNT = 10_000n; // 0.01 tUSD8 (6 decimals)
const AUTHORIZATION_SECONDS = 600n; // well under the contract's 1-hour maximum
const KEY_KIND = { encryption: 0, signing: 1 } as const;
const STATUS_PAID = 2;
const FORK_GAS_WEI = 10n ** 19n; // 10 tQDAY, fork only
const FORK_TUSD8 = 1_000_000n; // 1 tUSD8, fork only
// tUSD8's master minter (from the kit's Makefile). Only used on the fork, where anvil impersonates it.
const TUSD8_MASTER_MINTER: Address = "0x4d4b7031D35B74215bebe33F6AF6e682Ea99d0b1";
const INVOICE_TEXT = JSON.stringify({
  items: [{ description: "Lacre end-to-end test", quantity: 1, unitPrice: "0.01 tUSD8" }],
  due: "2026-12-31",
});

interface Step {
  readonly label: string;
  readonly hash: Hex;
  readonly gasUsed: bigint;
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
  const lacre = requiredAddress("LACRE_ADDRESS");
  const ctx: Context = { client: client as PublicClient, chain, rpcUrl, lacre, steps: [] };
  const onFork = chain.id === AEVUM_FORK_CHAIN_ID;
  const merchant = privateKeyToAccount(onFork ? generatePrivateKey() : requiredKey("MERCHANT_KEY"));
  const customer = privateKeyToAccount(onFork ? generatePrivateKey() : requiredKey("CUSTOMER_KEY"));
  console.log(`${chain.name} (chain ${chain.id}), Lacre at ${lacre}`);
  console.log(`merchant ${merchant.address}\ncustomer ${customer.address}`);
  if (onFork) await fundOnFork(ctx, [merchant.address, customer.address]);

  const merchantKeys = await generateSigningKeyPair();
  const customerKeys = await generateEncryptionKeyPair();
  await publishKey(ctx, merchant, KEY_KIND.signing, serializePublicKey(merchantKeys.publicKey), "merchant ML-DSA-65 key");
  await publishKey(ctx, customer, KEY_KIND.encryption, serializePublicKey(customerKeys.publicKey), "customer X-Wing key");

  const invoiceId = await createInvoice(ctx, merchant, customer.address, merchantKeys.secretKey);
  const plaintext = await readAndOpen(ctx, invoiceId, customerKeys.secretKey);
  if (plaintext !== INVOICE_TEXT) throw new Error("Decrypted invoice does not match what the merchant sealed.");
  console.log(`✓ invoice opened: signature valid, ${plaintext.length} bytes decrypted and matching`);

  const merchantBefore = await balanceOf(ctx, merchant.address);
  await pay(ctx, customer, invoiceId);
  await verifyPaid(ctx, invoiceId, merchant.address, merchantBefore);
  await printSummary(ctx);
}

// ---------- fork funding ----------

async function fundOnFork(ctx: Context, accounts: readonly Address[]): Promise<void> {
  const anvil = createTestClient({ mode: "anvil", chain: ctx.chain, transport: http(ctx.rpcUrl) }).extend(walletActions);
  const minterAbi = parseAbi([
    "function configureMinter(address minter, uint256 allowance) returns (bool)",
    "function mint(address to, uint256 amount) returns (bool)",
  ]);
  const minterCall = { account: TUSD8_MASTER_MINTER, chain: ctx.chain, address: TUSD8_ADDRESS, abi: minterAbi } as const;
  await anvil.setBalance({ address: TUSD8_MASTER_MINTER, value: FORK_GAS_WEI });
  await anvil.impersonateAccount({ address: TUSD8_MASTER_MINTER });
  const allowance = FORK_TUSD8 * BigInt(accounts.length);
  const configure = await anvil.writeContract({
    ...minterCall,
    functionName: "configureMinter",
    args: [TUSD8_MASTER_MINTER, allowance],
  });
  await ctx.client.waitForTransactionReceipt({ hash: configure });
  for (const account of accounts) {
    await anvil.setBalance({ address: account, value: FORK_GAS_WEI });
    const mint = await anvil.writeContract({ ...minterCall, functionName: "mint", args: [account, FORK_TUSD8] });
    await ctx.client.waitForTransactionReceipt({ hash: mint });
  }
  await anvil.stopImpersonatingAccount({ address: TUSD8_MASTER_MINTER });
  console.log("fork: funded both wallets with 10 tQDAY and 1 tUSD8");
}

// ---------- transactions ----------

/** Simulate first (a bad call fails here, not on chain), then send a legacy transaction. */
async function send(
  ctx: Context,
  account: LocalAccount,
  label: string,
  call: { readonly functionName: string; readonly args: readonly unknown[] },
): Promise<void> {
  const wallet = createWalletClient({ account, chain: ctx.chain, transport: http(ctx.rpcUrl) });
  const request = { account, address: ctx.lacre, abi: lacreAbi, ...call } as never;
  await ctx.client.simulateContract(request);
  const hash = await wallet.writeContract({ ...(request as object), type: "legacy" } as never);
  const receipt = await ctx.client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${label} reverted (${hash})`);
  ctx.steps.push({ label, hash, gasUsed: receipt.gasUsed });
  console.log(`✓ ${label}: ${receipt.gasUsed} gas, block ${receipt.blockNumber}`);
}

async function publishKey(
  ctx: Context,
  account: LocalAccount,
  kind: number,
  serialized: string,
  label: string,
): Promise<void> {
  await send(ctx, account, `publish ${label}`, { functionName: "publishKey", args: [kind, stringToHex(serialized)] });
}

async function createInvoice(
  ctx: Context,
  merchant: LocalAccount,
  payer: Address,
  merchantSecret: SecretKey<"ml-dsa-65">,
): Promise<Hex> {
  const payerKey = await registryKey(ctx, payer, KEY_KIND.encryption);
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
  await send(ctx, merchant, "create invoice", {
    functionName: "createInvoice",
    args: [salt, payer, AMOUNT, toHex(sealed.ciphertext), toHex(sealed.signature)],
  });
  return sealed.invoiceId;
}

// ---------- reading back from the chain ----------

/** A key version from storage, then its full key from the KeyPublished event at the stored block. */
async function registryKey(
  ctx: Context,
  account: Address,
  kind: number,
  version?: number,
): Promise<{ serialized: string; keyHash: Hex }> {
  const read = { address: ctx.lacre, abi: lacreAbi } as const;
  const [activeVersion] = await ctx.client.readContract({ ...read, functionName: "activeKey", args: [account, kind] });
  const wanted = version ?? activeVersion;
  const stored = await ctx.client.readContract({ ...read, functionName: "keyVersion", args: [account, kind, wanted] });
  const [event] = await ctx.client.getContractEvents({
    ...read,
    eventName: "KeyPublished",
    args: { account, kind, version: wanted },
    fromBlock: stored.blockNumber,
    toBlock: stored.blockNumber,
  });
  if (!event?.args.publicKey) throw new Error(`No KeyPublished event for ${account} version ${wanted}`);
  return { serialized: hexToString(event.args.publicKey), keyHash: stored.keyHash };
}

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
  const merchantKey = await registryKey(ctx, invoice.merchant, KEY_KIND.signing, invoice.signingKeyVersion);
  const bytes = await open({
    ciphertext: hexToBytes(event.args.ciphertext),
    signature: hexToBytes(event.args.signature),
    fields: {
      chainId: BigInt(ctx.chain.id),
      contract: ctx.lacre,
      invoiceId,
      payer: invoice.payer,
      amount: invoice.amount,
      ciphertextHash: invoice.ciphertextHash,
    },
    merchantSigningKey: parseSigningPublicKey(merchantKey.serialized, merchantKey.keyHash),
    payerSecretKey: customerSecret,
  });
  return new TextDecoder().decode(bytes);
}

// ---------- payment ----------

async function pay(ctx: Context, customer: LocalAccount, invoiceId: Hex): Promise<void> {
  const nonce = await ctx.client.readContract({
    address: ctx.lacre,
    abi: lacreAbi,
    functionName: "authorizationNonce",
    args: [invoiceId],
  });
  // Chain time, not the local clock: the contract checks validBefore against block.timestamp.
  const { timestamp } = await ctx.client.getBlock();
  const validBefore = timestamp + AUTHORIZATION_SECONDS;
  const signature = await customer.signTypedData({
    domain: tusd8Domain(ctx.chain.id, TUSD8_ADDRESS),
    types: receiveWithAuthorizationTypes,
    primaryType: "ReceiveWithAuthorization",
    message: { from: customer.address, to: ctx.lacre, value: AMOUNT, validAfter: 0n, validBefore, nonce },
  });
  const { v, r, s, yParity } = parseSignature(signature);
  const vByte = v !== undefined ? Number(v) : 27 + (yParity ?? 0);
  await send(ctx, customer, "pay invoice (customer submits)", {
    functionName: "payWithAuthorization",
    args: [invoiceId, 0n, validBefore, vByte, r, s],
  });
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
  const { gasLimit } = await ctx.client.getBlock();
  const create = ctx.steps.find((step) => step.label === "create invoice");
  console.log("\nTransactions:");
  for (const step of ctx.steps) {
    const where = ctx.chain.id === aevumTestnet.id ? txUrl(step.hash) : step.hash;
    console.log(`  ${step.label.padEnd(34)} ${String(step.gasUsed).padStart(9)} gas  ${where}`);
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
