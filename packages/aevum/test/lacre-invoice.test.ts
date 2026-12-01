import assert from "node:assert/strict";
import { test } from "node:test";
import { keccak256, type Address, type Hex } from "viem";
import {
  LACRE_INVOICE_STATUS,
  LacreInvoiceError,
  isInvoiceId,
  onChainInvoice,
  readLacreInvoice,
  type LacreInvoiceReader,
} from "../src/lacre-invoice.ts";

const LACRE: Address = "0x1111111111111111111111111111111111111111";
const MERCHANT: Address = "0x2222222222222222222222222222222222222222";
const PAYER: Address = "0x3333333333333333333333333333333333333333";
const ID: Hex = `0x${"ab".repeat(32)}`;
const CIPHERTEXT: Hex = `0x${"cd".repeat(64)}`;
const SIGNATURE: Hex = `0x${"ef".repeat(16)}`;
const CREATED_BLOCK = 1234n;

const storedInvoice = {
  merchant: MERCHANT,
  createdBlock: CREATED_BLOCK,
  status: LACRE_INVOICE_STATUS.open,
  signingKeyVersion: 2,
  payer: PAYER,
  amount: 10_000n,
  ciphertextHash: keccak256(CIPHERTEXT),
};

const createdLog = {
  address: LACRE,
  blockNumber: CREATED_BLOCK,
  args: {
    id: ID,
    merchant: MERCHANT,
    payer: PAYER,
    amount: 10_000n,
    signingKeyVersion: 2,
    payerKeyVersion: 1,
    ciphertextHash: keccak256(CIPHERTEXT),
    ciphertext: CIPHERTEXT,
    signature: SIGNATURE,
  },
};

interface FakeOptions {
  invoice?: Record<string, unknown>;
  logs?: readonly Record<string, unknown>[];
}

/** A client that answers like the chain would, and records the event query it received. */
function fakeClient({ invoice = storedInvoice, logs = [createdLog] }: FakeOptions = {}) {
  const queries: Record<string, unknown>[] = [];
  const client = {
    readContract: async (call: { functionName: string; address: Address; args: readonly unknown[] }) => {
      assert.equal(call.functionName, "invoiceOf");
      assert.equal(call.address, LACRE);
      assert.deepEqual(call.args, [ID]);
      return invoice;
    },
    getContractEvents: async (query: Record<string, unknown>) => {
      queries.push(query);
      return logs;
    },
  } as unknown as LacreInvoiceReader;
  return { client, queries };
}

const withArgs = (args: Record<string, unknown>) => ({ ...createdLog, args: { ...createdLog.args, ...args } });

async function rejectsWith(promise: Promise<unknown>, code: string, label = code) {
  await assert.rejects(
    promise,
    (error: unknown) => error instanceof LacreInvoiceError && error.code === code,
    label,
  );
}

test("isInvoiceId accepts exactly 32 bytes of hex", () => {
  assert.equal(isInvoiceId(ID), true);
  assert.equal(isInvoiceId(`0x${"AB".repeat(32)}`), true);
  for (const bad of ["", "0x", ID.slice(0, -2), `${ID}00`, ID.slice(2), `0x${"zz".repeat(32)}`, ` ${ID}`, `${ID}\n`]) {
    assert.equal(isInvoiceId(bad), false, JSON.stringify(bad));
  }
});

test("reads the stored invoice and its InvoiceCreated event from the stored block only", async () => {
  const { client, queries } = fakeClient();
  const record = await readLacreInvoice(client, LACRE, ID);

  assert.equal(queries.length, 1);
  const { abi: _abi, ...query } = queries[0] ?? {};
  assert.deepEqual(query, {
    address: LACRE,
    eventName: "InvoiceCreated",
    args: { id: ID },
    fromBlock: CREATED_BLOCK,
    toBlock: CREATED_BLOCK,
  });
  assert.deepEqual(record, {
    invoiceId: ID,
    merchant: MERCHANT,
    payer: PAYER,
    amount: 10_000n,
    status: LACRE_INVOICE_STATUS.open,
    signingKeyVersion: 2,
    payerKeyVersion: 1,
    createdBlock: CREATED_BLOCK,
    ciphertextHash: keccak256(CIPHERTEXT),
    ciphertext: CIPHERTEXT,
    signature: SIGNATURE,
  });
});

test("onChainInvoice takes the fields open() verifies from the contract's storage", async () => {
  const record = await readLacreInvoice(fakeClient().client, LACRE, ID);
  assert.deepEqual(onChainInvoice(record), {
    invoiceId: ID,
    merchant: MERCHANT,
    payer: PAYER,
    amount: 10_000n,
    signingKeyVersion: 2,
    ciphertextHash: keccak256(CIPHERTEXT),
  });
});

test("refuses a malformed id before any RPC call", async () => {
  const { client, queries } = fakeClient();
  await rejectsWith(readLacreInvoice(client, LACRE, "0x1234" as Hex), "INVALID_ID");
  assert.equal(queries.length, 0);
});

test("refuses an invoice the contract does not know", async () => {
  const { client, queries } = fakeClient({ invoice: { ...storedInvoice, status: LACRE_INVOICE_STATUS.none } });
  await rejectsWith(readLacreInvoice(client, LACRE, ID), "UNKNOWN_INVOICE");
  assert.equal(queries.length, 0);
});

test("refuses when the event is missing or not unique", async () => {
  await rejectsWith(readLacreInvoice(fakeClient({ logs: [] }).client, LACRE, ID), "EVENT_NOT_FOUND");
  await rejectsWith(readLacreInvoice(fakeClient({ logs: [createdLog, createdLog] }).client, LACRE, ID), "EVENT_AMBIGUOUS");
});

test("refuses an event that disagrees with the contract's storage (the RPC is not trusted)", async () => {
  const other: Address = "0x4444444444444444444444444444444444444444";
  const cases: [string, Record<string, unknown>][] = [
    ["log from another contract", { ...createdLog, address: other }],
    ["log from another block", { ...createdLog, blockNumber: CREATED_BLOCK + 1n }],
    ["another id", withArgs({ id: `0x${"00".repeat(32)}` })],
    ["another merchant", withArgs({ merchant: other })],
    ["another payer", withArgs({ payer: other })],
    ["another amount", withArgs({ amount: 1n })],
    ["another signing key version", withArgs({ signingKeyVersion: 3 })],
    ["another ciphertext hash", withArgs({ ciphertextHash: `0x${"00".repeat(32)}` })],
    ["missing payer key version", withArgs({ payerKeyVersion: undefined })],
    ["missing ciphertext", withArgs({ ciphertext: undefined })],
    ["missing signature", withArgs({ signature: undefined })],
  ];
  for (const [label, log] of cases) {
    await rejectsWith(readLacreInvoice(fakeClient({ logs: [log] }).client, LACRE, ID), "EVENT_MISMATCH", label);
  }
});

test("refuses a ciphertext that does not hash to the stored hash", async () => {
  const tampered = withArgs({ ciphertext: `0x${"ce".repeat(64)}` });
  await rejectsWith(readLacreInvoice(fakeClient({ logs: [tampered] }).client, LACRE, ID), "CIPHERTEXT_HASH_MISMATCH");
});

test("address comparisons ignore checksum case; the record keeps the storage values", async () => {
  const lower = { ...createdLog, address: LACRE.toLowerCase(), args: { ...createdLog.args, merchant: MERCHANT.toLowerCase() } };
  const record = await readLacreInvoice(fakeClient({ logs: [lower] }).client, LACRE, ID);
  assert.equal(record.merchant, MERCHANT);
});
