// The Merchant screen's logic (task 7): invoice text schema, payer and amount parsing, the payer's and
// merchant's registered keys, and creating an invoice whose id is verified on our RPC before the link.
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { decodeFunctionData, getAddress, hexToBytes, keccak256, stringToHex } from "viem";
import { lacreAbi } from "@aevum-kit/aevum";
import {
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  invoiceId,
  MAX_AMOUNT,
  open,
  registryKeyHash,
  serializePublicKey,
} from "@lacre/crypto";
import { decodeInvoiceText, encodeInvoiceText, InvoiceTextError } from "../src/lib/invoice/text.ts";
import {
  createInvoice,
  formatAmount,
  MerchantError,
  parseAmount,
  parsePayer,
  prepareDraft,
  readPayerKey,
} from "../src/lib/invoice/merchant.ts";
import { MemoryVaultStore } from "../src/lib/vault/store.ts";
import { Vault } from "../src/lib/vault/vault.ts";

const LACRE = "0x1111111111111111111111111111111111111111";
const MERCHANT = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const PAYER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const CHAIN_ID = 44005n;
const isMerchant = (code) => (error) => error instanceof MerchantError && error.code === code;
const isText = (code) => (error) => error instanceof InvoiceTextError && error.code === code;

// ---------- invoice text (shared with the pay screen) ----------

test("invoice text round-trips as canonical JSON with only description and due date", () => {
  const bytes = encodeInvoiceText({ description: "Design work, November\nThanks!", dueDate: "2026-12-31" });
  assert.equal(
    new TextDecoder().decode(bytes),
    '{"kind":"lacre-invoice-text","v":1,"description":"Design work, November\\nThanks!","dueDate":"2026-12-31"}',
  );
  assert.deepEqual(decodeInvoiceText(bytes), { description: "Design work, November\nThanks!", dueDate: "2026-12-31" });
});

test("the description is NFC-normalized on encode and must already be NFC on decode", () => {
  const decomposed = "Café order";
  const bytes = encodeInvoiceText({ description: decomposed, dueDate: "2026-12-31" });
  assert.equal(decodeInvoiceText(bytes).description, "Café order");
  const raw = new TextEncoder().encode(JSON.stringify({ kind: "lacre-invoice-text", v: 1, description: decomposed, dueDate: "2026-12-31" }));
  assert.throws(() => decodeInvoiceText(raw), isText("DESCRIPTION_CHARACTERS"));
});

test("control, bidi, zero-width and private-use characters are refused; newlines are allowed", () => {
  for (const bad of ["a‮b", "a​b", "a\u0007b", "a\rb", "a b", "ab", "a\tb"]) {
    assert.throws(() => encodeInvoiceText({ description: bad, dueDate: "2026-12-31" }), isText("DESCRIPTION_CHARACTERS"), JSON.stringify(bad));
  }
  assert.throws(() => encodeInvoiceText({ description: "  \n ", dueDate: "2026-12-31" }), isText("DESCRIPTION_EMPTY"));
  assert.throws(() => encodeInvoiceText({ description: "x".repeat(1001), dueDate: "2026-12-31" }), isText("DESCRIPTION_TOO_LONG"));
  encodeInvoiceText({ description: "🧾".repeat(1000), dueDate: "2026-12-31" });
});

test("the due date is a real calendar date", () => {
  for (const bad of ["2026-02-30", "2026-13-01", "26-12-01", "2026-1-01", "", "2019-12-31", "2101-01-01", "2026-12-01T00:00"]) {
    assert.throws(() => encodeInvoiceText({ description: "x", dueDate: bad }), isText("DUE_DATE_INVALID"), bad);
  }
  encodeInvoiceText({ description: "x", dueDate: "2028-02-29" });
});

test("decode refuses anything but the exact canonical form", () => {
  const ok = { kind: "lacre-invoice-text", v: 1, description: "x", dueDate: "2026-12-31" };
  const enc = (value) => new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));
  for (const bad of [
    "not json",
    JSON.stringify(ok, null, 1),
    { ...ok, v: 2 },
    { ...ok, kind: "other" },
    { ...ok, extra: 1 },
    { kind: ok.kind, v: 1, dueDate: ok.dueDate, description: ok.description },
    '{"kind":"lacre-invoice-text","v":1,"description":"x","description":"y","dueDate":"2026-12-31"}',
  ]) {
    assert.throws(() => decodeInvoiceText(enc(bad)), (e) => e instanceof InvoiceTextError, JSON.stringify(bad));
  }
  assert.throws(() => decodeInvoiceText(new Uint8Array([0xff, 0xfe])), isText("MALFORMED"));
});

// ---------- payer and amount ----------

test("the payer must be an EIP-55 checksummed address, not the merchant, not zero", () => {
  assert.equal(parsePayer(`  ${PAYER} `, MERCHANT), PAYER);
  assert.throws(() => parsePayer(PAYER.toLowerCase(), MERCHANT), isMerchant("PAYER_CHECKSUM"));
  assert.throws(() => parsePayer(PAYER.replace("C44", "c44"), MERCHANT), isMerchant("PAYER_CHECKSUM"));
  assert.throws(() => parsePayer(PAYER.toUpperCase().replace("0X", "0x"), MERCHANT), isMerchant("PAYER_CHECKSUM"));
  for (const bad of ["", "0x123", PAYER.slice(2), `${PAYER}00`, "vitalik.eth", `${PAYER.slice(0, -1)}g`]) {
    assert.throws(() => parsePayer(bad, MERCHANT), isMerchant("PAYER_INVALID"), bad);
  }
  assert.throws(() => parsePayer(MERCHANT, MERCHANT), isMerchant("PAYER_IS_MERCHANT"));
  assert.throws(() => parsePayer(getAddress("0x0000000000000000000000000000000000000000"), MERCHANT), isMerchant("PAYER_INVALID"));
});

test("amounts are exact decimal text with at most 6 decimals, from 1 unit to the uint96 maximum", () => {
  assert.equal(parseAmount("12.5"), 12_500_000n);
  assert.equal(parseAmount("0.000001"), 1n);
  assert.equal(parseAmount("1"), 1_000_000n);
  assert.equal(parseAmount(" 3.10 "), 3_100_000n);
  assert.equal(parseAmount("0.1"), 100_000n, "no floating point: 0.1 is exactly 100000 units");
  const max = `${MAX_AMOUNT / 1_000_000n}.${(MAX_AMOUNT % 1_000_000n).toString().padStart(6, "0")}`;
  assert.equal(parseAmount(max), MAX_AMOUNT);
  for (const bad of ["", ".5", "1.", "1.0000001", "01", "+1", "-1", "1e3", "1,000", "1 000", "0x10", "NaN", "Infinity", "１"]) {
    assert.throws(() => parseAmount(bad), isMerchant("AMOUNT_INVALID"), bad);
  }
  assert.throws(() => parseAmount("0"), isMerchant("AMOUNT_TOO_SMALL"));
  assert.throws(() => parseAmount("0.000000"), isMerchant("AMOUNT_TOO_SMALL"));
  assert.throws(() => parseAmount(`${max.split(".")[0]}.${"9".repeat(6)}`), isMerchant("AMOUNT_TOO_LARGE"));
});

test("formatAmount shows exact units with tUSD8's 6 decimals", () => {
  assert.equal(formatAmount(12_500_000n), "12.5");
  assert.equal(formatAmount(1n), "0.000001");
  assert.equal(formatAmount(3_000_000n), "3");
});

test("prepareDraft returns exactly what the payer will see", () => {
  const draft = prepareDraft({ payer: PAYER, amount: "2.25", description: "Café", dueDate: "2026-12-31" }, MERCHANT);
  assert.equal(draft.payer, PAYER);
  assert.equal(draft.amount, 2_250_000n);
  assert.deepEqual(draft.text, { description: "Café", dueDate: "2026-12-31" });
  assert.deepEqual(decodeInvoiceText(draft.plaintext), draft.text);
});

// ---------- keys and creating the invoice ----------

let payerKeys;
let merchantKeys;
before(async () => {
  payerKeys = await generateEncryptionKeyPair();
  merchantKeys = await generateSigningKeyPair();
});

/** Registry and invoices like Lacre.sol, plus the events, for a client that reads them back. */
function fakeChain({ payerRevoked = false, payerHasKey = true, tamperEvent } = {}) {
  const payerSerialized = serializePublicKey(payerKeys.publicKey);
  const merchantSerialized = serializePublicKey(merchantKeys.publicKey);
  const registry = {
    [`${PAYER}/0`]: payerHasKey
      ? [{ keyHash: registryKeyHash(payerSerialized), blockNumber: 10n, revoked: payerRevoked, publicKey: stringToHex(payerSerialized) }]
      : [],
    [`${MERCHANT}/1`]: [{ keyHash: registryKeyHash(merchantSerialized), blockNumber: 11n, revoked: false, publicKey: stringToHex(merchantSerialized) }],
  };
  const invoices = new Map();
  const invoiceLogs = [];
  let block = 100n;
  const sent = [];
  const rpc = {
    async readContract({ functionName, args }) {
      if (functionName === "activeKey") {
        const list = registry[`${getAddress(args[0])}/${args[1]}`] ?? [];
        return [list.length, list.at(-1)?.revoked ?? false];
      }
      if (functionName === "keyVersion") {
        const v = registry[`${getAddress(args[0])}/${args[1]}`][args[2] - 1];
        return { keyHash: v.keyHash, blockNumber: v.blockNumber, revoked: v.revoked };
      }
      if (functionName === "invoiceOf") return invoices.get(args[0]) ?? { status: 0 };
      throw new Error(functionName);
    },
    async getContractEvents({ eventName, args, fromBlock }) {
      if (eventName === "KeyPublished") {
        const v = registry[`${getAddress(args.account)}/${args.kind}`][args.version - 1];
        return [
          {
            address: LACRE,
            blockNumber: v.blockNumber,
            args: { account: args.account, kind: args.kind, version: args.version, keyHash: v.keyHash, publicKey: v.publicKey },
          },
        ];
      }
      return invoiceLogs.filter((l) => l.blockNumber === fromBlock && l.args.id === args.id);
    },
  };
  return {
    rpc,
    sent,
    async send(tx) {
      sent.push(tx);
      const { functionName, args } = decodeFunctionData({ abi: lacreAbi, data: tx.data });
      assert.equal(functionName, "createInvoice");
      const [salt, payer, amount, ciphertext, signature] = args;
      const id = invoiceId(MERCHANT, salt);
      block += 1n;
      const ciphertextHash = keccak256(ciphertext);
      invoices.set(id, { merchant: MERCHANT, createdBlock: block, status: 1, signingKeyVersion: 1, payer, amount, ciphertextHash });
      const eventArgs = { id, merchant: MERCHANT, payer, amount, signingKeyVersion: 1, payerKeyVersion: 1, ciphertextHash, ciphertext, signature };
      invoiceLogs.push({ address: LACRE, blockNumber: block, args: tamperEvent ? tamperEvent(eventArgs) : eventArgs });
      return { blockNumber: block, status: "success" };
    },
    registryReader: {
      signingKey: async (account, version) => {
        const v = registry[`${getAddress(account)}/1`][version - 1];
        return { account, version, serialized: merchantSerialized, keyHash: v.keyHash, revoked: v.revoked };
      },
    },
  };
}

async function merchantVault() {
  const vault = new Vault(new MemoryVaultStore());
  const prf = crypto.getRandomValues(new Uint8Array(32));
  await vault.createWithPasskey({ credentialId: crypto.getRandomValues(new Uint8Array(16)), prfOutputs: [prf.slice(), prf.slice()] });
  await vault.addKey({
    chainId: CHAIN_ID,
    contract: LACRE,
    account: MERCHANT,
    publicKey: serializePublicKey(merchantKeys.publicKey),
    secretKey: { ...merchantKeys.secretKey, bytes: merchantKeys.secretKey.bytes.slice() },
    keyVersion: 1,
  });
  return vault;
}

const draft = () => prepareDraft({ payer: PAYER, amount: "12.5", description: "Design work", dueDate: "2026-12-31" }, MERCHANT);
const deps = (chain, vault, extra = {}) => ({
  vault,
  rpc: chain.rpc,
  lacre: LACRE,
  chainId: CHAIN_ID,
  merchant: MERCHANT,
  send: (tx) => chain.send(tx),
  draft: draft(),
  ...extra,
});

test("readPayerKey returns the payer's active, unrevoked X-Wing key with its version", async () => {
  const key = await readPayerKey(fakeChain().rpc, LACRE, PAYER);
  assert.equal(key.version, 1);
  assert.deepEqual(key.publicKey.bytes, payerKeys.publicKey.bytes);
  await assert.rejects(readPayerKey(fakeChain({ payerRevoked: true }).rpc, LACRE, PAYER), isMerchant("PAYER_KEY_REVOKED"));
  await assert.rejects(readPayerKey(fakeChain({ payerHasKey: false }).rpc, LACRE, PAYER), isMerchant("PAYER_NO_KEY"));
});

test("creating an invoice: sealed to the payer, signed by the active key, id verified on our RPC, link holds only the id", async () => {
  const chain = fakeChain();
  const result = await createInvoice(deps(chain, await merchantVault()));
  assert.match(result.invoiceId, /^0x[0-9a-f]{64}$/);
  assert.equal(result.path, `/pay?id=${result.invoiceId}`);
  const { args } = decodeFunctionData({ abi: lacreAbi, data: chain.sent[0].data });
  const [salt, payer, amount, ciphertext, signature] = args;
  assert.equal(result.invoiceId, invoiceId(MERCHANT, salt), "the id is recomputed from merchant and salt");
  assert.equal(payer, PAYER);
  assert.equal(amount, 12_500_000n);
  assert.ok(!result.path.includes(salt.slice(2)), "the link does not contain the salt");
  // The payer can open it, and sees exactly the draft's text.
  const plaintext = await open({
    chainId: CHAIN_ID,
    contract: LACRE,
    invoice: { invoiceId: result.invoiceId, merchant: MERCHANT, payer: PAYER, amount, signingKeyVersion: 1, ciphertextHash: keccak256(ciphertext) },
    ciphertext: hexToBytes(ciphertext),
    signature: hexToBytes(signature),
    registry: chain.registryReader,
    payerSecretKey: payerKeys.secretKey,
  });
  assert.deepEqual(decodeInvoiceText(plaintext), draft().text);
});

test("no link when the InvoiceCreated event read back does not match what was sent", async () => {
  const chain = fakeChain({ tamperEvent: (args) => ({ ...args, payer: MERCHANT }) });
  await assert.rejects(createInvoice(deps(chain, await merchantVault())), isMerchant("INVOICE_MISMATCH"));
});

test("nothing is sent when the payer has no usable key or the merchant's signing key is not in this vault", async () => {
  const revoked = fakeChain({ payerRevoked: true });
  await assert.rejects(createInvoice(deps(revoked, await merchantVault())), isMerchant("PAYER_KEY_REVOKED"));
  assert.equal(revoked.sent.length, 0);
  const chain = fakeChain();
  const empty = new Vault(new MemoryVaultStore());
  await empty.createWithPassword("a long enough password!");
  await assert.rejects(createInvoice(deps(chain, empty)), isMerchant("MERCHANT_KEY_MISSING"));
  assert.equal(chain.sent.length, 0);
});

test("a draft can't be sent from the payer's own account", async () => {
  const chain = fakeChain();
  await assert.rejects(createInvoice(deps(chain, await merchantVault(), { merchant: PAYER })), isMerchant("PAYER_IS_MERCHANT"));
  assert.equal(chain.sent.length, 0);
});

test("worst case: 1,000 of the widest allowed characters plus the JSON and a full date seal under the ciphertext limit", async () => {
  const { MAX_PLAINTEXT_BYTES, MAX_CIPHERTEXT_BYTES, seal, randomSalt } = await import("@lacre/crypto");
  // 4-byte UTF-8 characters are the widest; quotes and backslashes are the characters JSON escapes into 2 bytes.
  const widest = { description: "😀".repeat(1000), dueDate: "2099-12-31" };
  const escaped = { description: '"\\'.repeat(500), dueDate: "2099-12-31" };
  for (const text of [widest, escaped]) {
    const plaintext = encodeInvoiceText(text);
    assert.ok(plaintext.length <= MAX_PLAINTEXT_BYTES, `${plaintext.length} bytes`);
    const sealed = await seal({
      plaintext,
      chainId: CHAIN_ID,
      contract: LACRE,
      merchant: MERCHANT,
      salt: randomSalt(),
      payer: PAYER,
      amount: 1n,
      payerEncryptionKey: payerKeys.publicKey,
      merchantSigningKey: merchantKeys.secretKey,
    });
    assert.ok(sealed.ciphertext.length <= MAX_CIPHERTEXT_BYTES, `${sealed.ciphertext.length} ciphertext bytes`);
  }
  assert.equal(encodeInvoiceText(widest).length, 4000 + '{"kind":"lacre-invoice-text","v":1,"description":"","dueDate":"2099-12-31"}'.length);
});

test("the signature is verified with the registered key before createInvoice; a mismatched secret sends nothing", async () => {
  const chain = fakeChain();
  const vault = new Vault(new MemoryVaultStore());
  const prf = crypto.getRandomValues(new Uint8Array(32));
  await vault.createWithPasskey({ credentialId: crypto.getRandomValues(new Uint8Array(16)), prfOutputs: [prf.slice(), prf.slice()] });
  const wrong = await generateSigningKeyPair();
  // The registered public key with a secret that does not belong to it (what a zeroed key also gives).
  await vault.addKey({
    chainId: CHAIN_ID,
    contract: LACRE,
    account: MERCHANT,
    publicKey: serializePublicKey(merchantKeys.publicKey),
    secretKey: wrong.secretKey,
    keyVersion: 1,
  });
  await assert.rejects(createInvoice(deps(chain, vault)), isMerchant("SIGNATURE_CHECK_FAILED"));
  assert.equal(chain.sent.length, 0);
});
