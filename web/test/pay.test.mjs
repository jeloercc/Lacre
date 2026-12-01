// The Customer pay screen's logic (task 8): the /pay id check, opening and verifying the invoice, the
// EIP-3009 authorization (domain checked against DOMAIN_SEPARATOR, nonce, window), the checks right
// before signing, and the payment. No EVM private key is used: signer recovery is injected here, and
// real signing is exercised on `make fork` (anvil signs).
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { decodeFunctionData, domainSeparator, encodeAbiParameters, encodeEventTopics, getAddress, keccak256, toHex } from "viem";
import { aevumTestnet, lacreAbi, tusd8Domain, TUSD8_ADDRESS } from "@aevum-kit/aevum";
import {
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  invoiceId as computeInvoiceId,
  randomSalt,
  registryKeyHash,
  seal,
  serializePublicKey,
} from "@lacre/crypto";
import { encodeInvoiceText } from "../src/lib/invoice/text.ts";
import {
  AUTHORIZATION_SECONDS,
  checkBeforeSigning,
  openInvoice,
  parseInvoiceIdParam,
  PayError,
  payInvoice,
  preparePayment,
} from "../src/lib/invoice/pay.ts";
import { MemoryVaultStore } from "../src/lib/vault/store.ts";
import { Vault } from "../src/lib/vault/vault.ts";

const LACRE = "0x1111111111111111111111111111111111111111";
const MERCHANT = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const PAYER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const OTHER = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const CHAIN_ID = 44005n;
const AMOUNT = 12_500_000n;
const NOW = 1_800_000_000n;
const isPay = (code) => (error) => error instanceof PayError && error.code === code;

// ---------- the /pay?id= parameter ----------

test("the id must be exactly 32 bytes of hex", () => {
  const id = `0x${"ab".repeat(32)}`;
  assert.equal(parseInvoiceIdParam(id), id);
  assert.equal(parseInvoiceIdParam(id.toUpperCase().replace("0X", "0x")), id, "normalized to lowercase");
  for (const bad of [null, undefined, "", "0x", id.slice(0, -2), `${id}00`, id.slice(2), ` ${id}`, `${id}#`, `0x${"zz".repeat(32)}`]) {
    assert.throws(() => parseInvoiceIdParam(bad), isPay("INVALID_ID"), String(bad));
  }
});

// ---------- a chain with one sealed invoice ----------

let payerKeys;
let merchantKeys;
before(async () => {
  payerKeys = await generateEncryptionKeyPair();
  merchantKeys = await generateSigningKeyPair();
});

async function sealedInvoice({ text = { description: "Design work", dueDate: "2026-12-31" } } = {}) {
  const salt = randomSalt();
  const sealed = await seal({
    plaintext: encodeInvoiceText(text),
    chainId: CHAIN_ID,
    contract: LACRE,
    merchant: MERCHANT,
    salt,
    payer: PAYER,
    amount: AMOUNT,
    payerEncryptionKey: payerKeys.publicKey,
    merchantSigningKey: merchantKeys.secretKey,
  });
  return { id: computeInvoiceId(MERCHANT, salt), sealed };
}

/** An InvoicePaid log as Lacre emits it, ABI-encoded like a real receipt's. */
function paidLog({ id, payer = PAYER, merchant = MERCHANT, amount = AMOUNT, address = LACRE }) {
  return {
    address,
    topics: encodeEventTopics({ abi: lacreAbi, eventName: "InvoicePaid", args: { id, payer, merchant } }),
    data: encodeAbiParameters([{ type: "uint96" }], [amount]),
  };
}

function fakeChain(invoice, options = {}) {
  const merchantSerialized = serializePublicKey(merchantKeys.publicKey);
  const merchantKeyHash = registryKeyHash(merchantSerialized);
  const state = {
    status: 1,
    merchantRevoked: options.merchantRevoked ?? false,
    tusd8: options.tusd8 ?? AMOUNT,
    native: options.native ?? 10n ** 18n,
    domainSeparator: options.domainSeparator ?? domainSeparator({ domain: tusd8Domain(Number(CHAIN_ID), TUSD8_ADDRESS) }),
    nonce: options.nonce ?? keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [LACRE, invoice.id])),
    timestamp: options.timestamp ?? NOW,
  };
  const ciphertextHash = keccak256(toHex(invoice.sealed.ciphertext));
  const stored = () => ({ merchant: MERCHANT, createdBlock: 100n, status: state.status, signingKeyVersion: 1, payer: PAYER, amount: AMOUNT, ciphertextHash });
  return {
    state,
    async readContract({ address, functionName, args }) {
      if (functionName === "invoiceOf") return args[0] === invoice.id ? stored() : { status: 0 };
      if (functionName === "authorizationNonce") return state.nonce;
      if (functionName === "DOMAIN_SEPARATOR") {
        assert.equal(address, TUSD8_ADDRESS);
        return state.domainSeparator;
      }
      if (functionName === "balanceOf") return getAddress(args[0]) === PAYER ? state.tusd8 : 0n;
      if (functionName === "activeKey") return [1, state.merchantRevoked];
      if (functionName === "keyVersion") return { keyHash: merchantKeyHash, blockNumber: 11n, revoked: state.merchantRevoked };
      throw new Error(functionName);
    },
    async getContractEvents({ eventName, args }) {
      if (eventName === "KeyPublished") {
        return [
          {
            address: LACRE,
            blockNumber: 11n,
            args: { account: args.account, kind: args.kind, version: args.version, keyHash: merchantKeyHash, publicKey: toHex(merchantSerialized) },
          },
        ];
      }
      const eventArgs = {
        id: invoice.id,
        merchant: MERCHANT,
        payer: PAYER,
        amount: AMOUNT,
        signingKeyVersion: 1,
        payerKeyVersion: 1,
        ciphertextHash,
        ciphertext: toHex(options.ciphertext ?? invoice.sealed.ciphertext),
        signature: toHex(options.signature ?? invoice.sealed.signature),
      };
      return [{ address: LACRE, blockNumber: 100n, args: eventArgs }];
    },
    async getBlock() {
      return { timestamp: state.timestamp, number: 200n };
    },
    async getBalance({ address }) {
      return getAddress(address) === PAYER ? state.native : 0n;
    },
    async getGasPrice() {
      return 1_000_000_000n;
    },
    async waitForTransactionReceipt({ hash }) {
      const logs = state.receiptLogs ?? [paidLog({ id: invoice.id })];
      return { transactionHash: hash, from: PAYER.toLowerCase(), to: LACRE, status: "success", blockNumber: 201n, logs };
    },
  };
}

async function payerVault({ withKey = true } = {}) {
  const vault = new Vault(new MemoryVaultStore());
  const prf = crypto.getRandomValues(new Uint8Array(32));
  await vault.createWithPasskey({ credentialId: crypto.getRandomValues(new Uint8Array(16)), prfOutputs: [prf.slice(), prf.slice()] });
  if (withKey) {
    await vault.addKey({
      chainId: CHAIN_ID,
      contract: LACRE,
      account: PAYER,
      publicKey: serializePublicKey(payerKeys.publicKey),
      secretKey: { ...payerKeys.secretKey, bytes: payerKeys.secretKey.bytes.slice() },
      keyVersion: 1,
    });
  }
  return vault;
}

// ---------- opening ----------

test("openInvoice verifies and decrypts with one use of the payer's key, and keeps on-chain fields apart from the text", async () => {
  const invoice = await sealedInvoice();
  const vault = await payerVault();
  const uses = [];
  const original = vault.withSecretKey.bind(vault);
  vault.withSecretKey = (id, use, fn, opts) => {
    uses.push(use);
    return original(id, use, fn, opts);
  };
  const opened = await openInvoice({ vault, rpc: fakeChain(invoice), lacre: LACRE, chainId: CHAIN_ID, account: PAYER, invoiceId: invoice.id });
  assert.deepEqual(uses, ["decrypt"]);
  assert.deepEqual(opened.text, { description: "Design work", dueDate: "2026-12-31" });
  assert.equal(opened.record.merchant, MERCHANT);
  assert.equal(opened.record.amount, AMOUNT);
  assert.equal(opened.record.payer, PAYER);
});

test("openInvoice refuses an unknown invoice, another account's invoice, or a missing key", async () => {
  const invoice = await sealedInvoice();
  const rpc = fakeChain(invoice);
  const base = { rpc, lacre: LACRE, chainId: CHAIN_ID, account: PAYER, invoiceId: invoice.id };
  await assert.rejects(openInvoice({ ...base, vault: await payerVault(), invoiceId: `0x${"00".repeat(32)}` }), isPay("INVOICE_NOT_FOUND"));
  await assert.rejects(openInvoice({ ...base, vault: await payerVault(), account: OTHER }), isPay("NOT_PAYER"));
  await assert.rejects(openInvoice({ ...base, vault: await payerVault({ withKey: false }) }), isPay("PAYER_KEY_MISSING"));
});

test("a tampered invoice is refused: changed ciphertext, forged signature, or a revoked merchant key", async () => {
  const invoice = await sealedInvoice();
  const other = await sealedInvoice({ text: { description: "Something else", dueDate: "2026-12-31" } });
  const base = { lacre: LACRE, chainId: CHAIN_ID, account: PAYER, invoiceId: invoice.id };
  const flipped = invoice.sealed.ciphertext.slice();
  flipped[100] ^= 1;
  await assert.rejects(openInvoice({ ...base, vault: await payerVault(), rpc: fakeChain(invoice, { ciphertext: flipped }) }), isPay("INVOICE_INVALID"));
  await assert.rejects(
    openInvoice({ ...base, vault: await payerVault(), rpc: fakeChain(invoice, { signature: other.sealed.signature }) }),
    isPay("INVOICE_INVALID"),
  );
  await assert.rejects(openInvoice({ ...base, vault: await payerVault(), rpc: fakeChain(invoice, { merchantRevoked: true }) }), isPay("MERCHANT_KEY_REVOKED"));
});

// ---------- preparing the authorization ----------

async function opened(rpc, invoice) {
  return openInvoice({ vault: await payerVault(), rpc, lacre: LACRE, chainId: CHAIN_ID, account: PAYER, invoiceId: invoice.id });
}

test("preparePayment builds the EIP-3009 authorization from the chain: amount, Lacre as recipient, window, nonce", async () => {
  const invoice = await sealedInvoice();
  const rpc = fakeChain(invoice);
  const { record } = await opened(rpc, invoice);
  const plan = await preparePayment({ rpc, lacre: LACRE, token: TUSD8_ADDRESS, chainId: CHAIN_ID, record });
  assert.equal(plan.amount, AMOUNT);
  assert.equal(plan.recipient, LACRE);
  assert.equal(plan.merchant, MERCHANT);
  assert.equal(plan.createdBlock, 100n);
  assert.equal(plan.validBefore, NOW + AUTHORIZATION_SECONDS);
  assert.deepEqual(plan.typedData.domain, tusd8Domain(Number(CHAIN_ID), TUSD8_ADDRESS));
  assert.deepEqual(plan.typedData.message, {
    from: PAYER,
    to: LACRE,
    value: AMOUNT,
    validAfter: 0n,
    validBefore: NOW + AUTHORIZATION_SECONDS,
    nonce: rpc.state.nonce,
  });
});

test("preparePayment refuses a token domain that does not match DOMAIN_SEPARATOR, or a nonce that does not match", async () => {
  const invoice = await sealedInvoice();
  const { record } = await opened(fakeChain(invoice), invoice);
  const prepare = (rpc) => preparePayment({ rpc, lacre: LACRE, token: TUSD8_ADDRESS, chainId: CHAIN_ID, record });
  await assert.rejects(prepare(fakeChain(invoice, { domainSeparator: `0x${"00".repeat(32)}` })), isPay("DOMAIN_MISMATCH"));
  await assert.rejects(prepare(fakeChain(invoice, { nonce: `0x${"00".repeat(32)}` })), isPay("NONCE_MISMATCH"));
});

// ---------- right before signing ----------

test("right before signing: the invoice must still be open and both balances enough", async () => {
  const invoice = await sealedInvoice();
  const check = (rpc) => checkBeforeSigning({ rpc, lacre: LACRE, token: TUSD8_ADDRESS, payer: PAYER, invoiceId: invoice.id, amount: AMOUNT });
  await check(fakeChain(invoice));
  const paid = fakeChain(invoice);
  paid.state.status = 2;
  await assert.rejects(check(paid), isPay("INVOICE_NOT_OPEN"));
  await assert.rejects(check(fakeChain(invoice, { tusd8: AMOUNT - 1n })), isPay("INSUFFICIENT_TUSD8"));
  await assert.rejects(check(fakeChain(invoice, { native: 1000n })), isPay("INSUFFICIENT_GAS"));
});

// ---------- paying ----------

/** An EIP-1193 wallet stand-in. It returns a fixed signature (recovery is injected) and can mark the invoice paid. */
function fakeWallet({ account = PAYER, chainId = Number(CHAIN_ID), onSend } = {}) {
  const calls = [];
  return {
    calls,
    async request({ method, params }) {
      calls.push({ method, params });
      if (method === "eth_chainId") return toHex(chainId);
      if (method === "eth_accounts") return [account];
      if (method === "eth_signTypedData_v4") return `0x${"11".repeat(32)}${"22".repeat(32)}1b`;
      if (method === "eth_gasPrice") return "0x3b9aca00";
      if (method === "eth_sendTransaction") {
        onSend?.();
        return `0x${"aa".repeat(32)}`;
      }
      throw new Error(method);
    },
  };
}

async function readyToPay(chainOptions = {}) {
  const invoice = await sealedInvoice();
  const rpc = fakeChain(invoice, chainOptions);
  const { record } = await opened(rpc, invoice);
  const plan = await preparePayment({ rpc, lacre: LACRE, token: TUSD8_ADDRESS, chainId: CHAIN_ID, record });
  return { invoice, rpc, plan };
}

const chain = aevumTestnet;
const methods = (wallet) => wallet.calls.map((c) => c.method);
const payWith = (wallet, rpc, plan, recoverSigner, account = PAYER) =>
  payInvoice({ session: { provider: wallet, account, chain, rpc }, rpc, lacre: LACRE, token: TUSD8_ADDRESS, plan, recoverSigner });

test("payInvoice signs the shown authorization, checks the signer, then sends payWithAuthorization and confirms it on our RPC", async () => {
  const { rpc, plan, invoice } = await readyToPay();
  const wallet = fakeWallet({ onSend: () => (rpc.state.status = 2) });
  const recovered = [];
  const receipt = await payWith(wallet, rpc, plan, async ({ signature: _signature, ...typedData }) => {
    recovered.push(typedData);
    return PAYER;
  });
  assert.equal(receipt.status, "success");
  assert.deepEqual(recovered[0].message, plan.typedData.message, "the signer is checked against exactly the shown authorization");
  const sent = wallet.calls.find((c) => c.method === "eth_sendTransaction").params[0];
  const { functionName, args } = decodeFunctionData({ abi: lacreAbi, data: sent.data });
  assert.equal(functionName, "payWithAuthorization");
  assert.deepEqual(args, [invoice.id, 0n, plan.validBefore, 27, `0x${"11".repeat(32)}`, `0x${"22".repeat(32)}`]);
  assert.equal(sent.to, LACRE);
});

test("a signature from anyone but the payer is refused and nothing is sent", async () => {
  const { rpc, plan } = await readyToPay();
  const wallet = fakeWallet();
  await assert.rejects(payWith(wallet, rpc, plan, async () => OTHER), isPay("WRONG_SIGNER"));
  assert.ok(!methods(wallet).includes("eth_sendTransaction"));
});

test("the wrong account or the wrong chain is refused before anything is signed", async () => {
  const { rpc, plan } = await readyToPay();
  const otherAccount = fakeWallet({ account: OTHER });
  await assert.rejects(payWith(otherAccount, rpc, plan, async () => OTHER, OTHER), isPay("WRONG_ACCOUNT"));
  assert.ok(!methods(otherAccount).includes("eth_signTypedData_v4"));
  const wrongChain = fakeWallet({ chainId: 1 });
  await assert.rejects(payWith(wrongChain, rpc, plan, async () => PAYER), (error) => error.code === "WRONG_CHAIN");
  assert.ok(!methods(wrongChain).includes("eth_signTypedData_v4"));
});

test("a short balance or a no-longer-open invoice at click time stops the payment before signing", async () => {
  const { rpc, plan } = await readyToPay();
  rpc.state.tusd8 = 0n;
  const wallet = fakeWallet();
  await assert.rejects(payWith(wallet, rpc, plan, async () => PAYER), isPay("INSUFFICIENT_TUSD8"));
  assert.ok(!methods(wallet).includes("eth_signTypedData_v4"));
  rpc.state.tusd8 = AMOUNT;
  rpc.state.status = 3;
  await assert.rejects(payWith(wallet, rpc, plan, async () => PAYER), isPay("INVOICE_NOT_OPEN"));
  assert.ok(!methods(wallet).includes("eth_signTypedData_v4"));
});

test("an authorization close to expiry must be reviewed again", async () => {
  const { rpc, plan } = await readyToPay();
  rpc.state.timestamp = plan.validBefore - 30n;
  const wallet = fakeWallet();
  await assert.rejects(payWith(wallet, rpc, plan, async () => PAYER), isPay("PLAN_EXPIRED"));
  assert.ok(!methods(wallet).includes("eth_signTypedData_v4"));
});

test("a payment that our RPC does not show as paid afterwards is reported, not assumed", async () => {
  const { rpc, plan } = await readyToPay();
  await assert.rejects(payWith(fakeWallet(), rpc, plan, async () => PAYER), isPay("PAYMENT_NOT_CONFIRMED"));
});

test("after paying, the receipt's InvoicePaid log must match what was shown", async () => {
  const OTHER_MERCHANT = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
  for (const [label, logs] of [
    ["another merchant", (id) => [paidLog({ id, merchant: OTHER_MERCHANT })]],
    ["another amount", (id) => [paidLog({ id, amount: AMOUNT - 1n })]],
    ["another contract", (id) => [paidLog({ id, address: OTHER_MERCHANT })]],
    ["no InvoicePaid log", () => []],
    ["two InvoicePaid logs", (id) => [paidLog({ id }), paidLog({ id })]],
  ]) {
    const { rpc, plan } = await readyToPay();
    rpc.state.receiptLogs = logs(plan.invoiceId);
    const wallet = fakeWallet({ onSend: () => (rpc.state.status = 2) });
    await assert.rejects(payWith(wallet, rpc, plan, async () => PAYER), isPay("PAYMENT_MISMATCH"), label);
  }
});
