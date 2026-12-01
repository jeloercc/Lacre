// Receipts and control (task 9): the chunked event scan, receipts, key versions and what a revocation
// blocks, rotation through the backup check (rule A), mandates, and writes confirmed on our RPC.
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { decodeFunctionData, getAddress } from "viem";
import { lacreAbi } from "@aevum-kit/aevum";
import { generateEncryptionKeyPair, generateSigningKeyPair, serializePublicKey } from "@lacre/crypto";
import { formatTimestamp, parseStrictAddress } from "../src/lib/format.ts";
import { ControlError, LOG_CHUNK, scanLacreEvents } from "../src/lib/control/scan.ts";
import { loadReceipts } from "../src/lib/control/receipts.ts";
import { deleteOldSigningKeys, readKeyVersions, revocationImpact, revokeKeyVersion, startRotation } from "../src/lib/control/keys.ts";
import { cancelInvoice } from "../src/lib/control/invoices.ts";
import { parseCaps, parseExpiry, readAgent, revokeMandate, setMandate, setMerchantAllowed } from "../src/lib/control/mandates.ts";
import { keysForScope, keysStep, registerKey } from "../src/lib/keys/flow.ts";
import { MemoryVaultStore } from "../src/lib/vault/store.ts";
import { Vault, VaultError } from "../src/lib/vault/vault.ts";

const LACRE = "0x1111111111111111111111111111111111111111";
const ME = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const PEER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const AGENT = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const ZERO = "0x0000000000000000000000000000000000000000";
const CHAIN_ID = 44005n;
const isControl = (code) => (error) => error instanceof ControlError && error.code === code;
const id = (n) => `0x${n.toString(16).padStart(64, "0")}`;

// ---------- shared formatting ----------

test("parseStrictAddress requires EIP-55 and reports why it refused", () => {
  assert.deepEqual(parseStrictAddress(` ${PEER} `), { ok: true, address: PEER });
  assert.deepEqual(parseStrictAddress(PEER.toLowerCase()), { ok: false, reason: "checksum" });
  assert.deepEqual(parseStrictAddress("0x12"), { ok: false, reason: "invalid" });
  assert.deepEqual(parseStrictAddress(ZERO), { ok: false, reason: "invalid" });
});

test("formatTimestamp shows local time and UTC", () => {
  assert.match(formatTimestamp(1_800_000_000n), /\(2027-01-15 08:00:00 UTC\)$/);
});

// ---------- the chunked scan ----------

function fakeLogs({ head = 2_500n, logs = [] } = {}) {
  const queries = [];
  return {
    queries,
    async getBlockNumber() {
      return head;
    },
    async getContractEvents(query) {
      queries.push(query);
      return logs.filter((l) => l.blockNumber >= query.fromBlock && l.blockNumber <= query.toBlock);
    },
  };
}

const created = (n, extra = {}) => ({
  address: LACRE,
  blockNumber: BigInt(n),
  args: { id: id(n), merchant: ME, payer: PEER, amount: 1_000_000n, signingKeyVersion: 1, payerKeyVersion: 1 },
  ...extra,
});

test("scans from the deploy block in chunks of at most 1,000 blocks, strict, on Lacre only", async () => {
  const client = fakeLogs();
  const { logs, complete } = await scanLacreEvents({ client, lacre: LACRE, eventName: "InvoiceCreated", args: { merchant: ME }, fromBlock: 100n });
  assert.equal(LOG_CHUNK, 1000n);
  assert.equal(complete, true);
  assert.deepEqual(logs, []);
  assert.deepEqual(
    client.queries.map((q) => [q.fromBlock, q.toBlock]),
    [
      [100n, 1099n],
      [1100n, 2099n],
      [2100n, 2500n],
    ],
  );
  for (const q of client.queries) {
    assert.equal(q.address, LACRE);
    assert.equal(q.strict, true);
    assert.deepEqual(q.args, { merchant: ME });
  }
});

test("keeps only logs from the Lacre address, inside the chunk, decoded and not removed", async () => {
  const good = created(150);
  const client = fakeLogs({ logs: [good, created(160, { address: PEER }), created(170, { args: undefined }), created(180, { removed: true })] });
  const { logs } = await scanLacreEvents({ client, lacre: LACRE, eventName: "InvoiceCreated", args: {}, fromBlock: 100n });
  assert.deepEqual(logs, [good]);
});

test("progress is reported, and a stopped scan returns what it has and says it is incomplete", async () => {
  const client = fakeLogs({ logs: [created(150), created(1500)] });
  const controller = new AbortController();
  const progress = [];
  const result = await scanLacreEvents({
    client,
    lacre: LACRE,
    eventName: "InvoiceCreated",
    args: {},
    fromBlock: 100n,
    signal: controller.signal,
    onProgress: (done, total) => {
      progress.push([done, total]);
      controller.abort();
    },
  });
  assert.equal(result.complete, false);
  assert.equal(result.logs.length, 1);
  assert.deepEqual(progress, [[1000n, 2401n]]);
  assert.equal(client.queries.length, 1);
});

test("a scan without a deploy block is refused instead of scanning from block 0", async () => {
  await assert.rejects(
    scanLacreEvents({ client: fakeLogs(), lacre: LACRE, eventName: "InvoiceCreated", args: {}, fromBlock: undefined }),
    isControl("NO_DEPLOY_BLOCK"),
  );
});

// ---------- a chain stand-in ----------

function fakeChain() {
  const invoices = new Map();
  const logs = [];
  const versions = { [`${ME}/0`]: [], [`${ME}/1`]: [] };
  const agents = new Map();
  const mandates = new Map();
  const allowed = new Set();
  const sent = [];
  const chain = {
    sent,
    invoices,
    logs,
    versions,
    agents,
    timestamp: 1_800_000_000n,
    confirmWrites: true,
    async getBlockNumber() {
      return 3_000n;
    },
    async getBlock() {
      return { timestamp: chain.timestamp };
    },
    async getContractEvents(query) {
      return logs.filter(
        (l) =>
          l.eventName === query.eventName &&
          l.blockNumber >= query.fromBlock &&
          l.blockNumber <= query.toBlock &&
          Object.entries(query.args ?? {}).every(([k, v]) => String(l.args[k]).toLowerCase() === String(v).toLowerCase()),
      );
    },
    async readContract({ functionName, args }) {
      switch (functionName) {
        case "invoiceOf":
          return invoices.get(args[0]) ?? { status: 0 };
        case "activeKey": {
          const list = versions[`${getAddress(args[0])}/${args[1]}`] ?? [];
          return [list.length, list.at(-1)?.revoked ?? false];
        }
        case "keyVersion":
          return versions[`${getAddress(args[0])}/${args[1]}`][args[2] - 1];
        case "agentOf":
          return agents.get(getAddress(args[0])) ?? { owner: ZERO, hasMandate: false, revoked: false };
        case "mandateOf":
          return mandates.get(getAddress(args[0])) ?? { perInvoiceCap: 0n, dailyCap: 0n, expiresAt: 0n };
        case "isMerchantAllowed":
          return allowed.has(`${getAddress(args[0])}/${getAddress(args[1])}`);
        default:
          throw new Error(functionName);
      }
    },
    /** Applies a write like Lacre.sol would (unless confirmWrites is off), and returns a receipt. */
    async send(tx) {
      sent.push(tx);
      const { functionName, args } = decodeFunctionData({ abi: lacreAbi, data: tx.data });
      if (chain.confirmWrites) {
        if (functionName === "cancelInvoice") invoices.get(args[0]).status = 3;
        if (functionName === "revokeKey") versions[`${ME}/${args[0]}`][args[1] - 1].revoked = true;
        if (functionName === "setMandate") {
          mandates.set(getAddress(args[0]), { perInvoiceCap: args[1], dailyCap: args[2], expiresAt: args[3] });
          agents.set(getAddress(args[0]), { ...agents.get(getAddress(args[0])), hasMandate: true });
        }
        if (functionName === "setMerchantAllowed") {
          const key = `${getAddress(args[0])}/${getAddress(args[1])}`;
          if (args[2]) allowed.add(key);
          else allowed.delete(key);
        }
        if (functionName === "revokeMandate") agents.set(getAddress(args[0]), { ...agents.get(getAddress(args[0])), revoked: true });
      }
      return { blockNumber: 3_001n, status: "success" };
    },
  };
  return chain;
}

function addInvoice(chain, n, { merchant = ME, payer = PEER, status = 1, signingKeyVersion = 1 } = {}) {
  const invoiceId = id(n);
  chain.invoices.set(invoiceId, { merchant, payer, amount: BigInt(n) * 1_000_000n, status, signingKeyVersion, createdBlock: BigInt(n), ciphertextHash: id(0) });
  chain.logs.push({
    eventName: "InvoiceCreated",
    address: LACRE,
    blockNumber: BigInt(n),
    args: { id: invoiceId, merchant, payer, amount: BigInt(n) * 1_000_000n, signingKeyVersion, payerKeyVersion: 1 },
  });
  return invoiceId;
}

// ---------- receipts ----------

test("receipts list invoices sent and received, newest first, with their current status from storage", async () => {
  const chain = fakeChain();
  addInvoice(chain, 200);
  addInvoice(chain, 1_500, { merchant: PEER, payer: ME, status: 2 });
  addInvoice(chain, 2_800, { status: 3 });
  addInvoice(chain, 2_900, { merchant: PEER, payer: AGENT });
  const { rows, complete } = await loadReceipts({ client: chain, lacre: LACRE, account: ME, deployBlock: 100n });
  assert.equal(complete, true);
  assert.deepEqual(
    rows.map((r) => [r.blockNumber, r.role, r.status]),
    [
      [2_800n, "merchant", 3],
      [1_500n, "payer", 2],
      [200n, "merchant", 1],
    ],
  );
  assert.equal(rows[1].counterparty, PEER);
  assert.equal(rows[0].amount, 2_800_000_000n);
});

// ---------- keys: versions, what a revocation blocks, rotation ----------

test("readKeyVersions lists every version with its revoked flag and which one is active", async () => {
  const chain = fakeChain();
  chain.versions[`${ME}/1`].push({ keyHash: id(1), blockNumber: 1n, revoked: true }, { keyHash: id(2), blockNumber: 2n, revoked: false });
  assert.deepEqual(await readKeyVersions(chain, LACRE, ME, "ml-dsa-65"), [
    { version: 2, keyHash: id(2), revoked: false, active: true },
    { version: 1, keyHash: id(1), revoked: true, active: false },
  ]);
  assert.deepEqual(await readKeyVersions(chain, LACRE, ME, "x-wing"), []);
});

test("revoking a signing version blocks the open invoices signed with it; an X-Wing version blocks none but stops new ones", async () => {
  const chain = fakeChain();
  addInvoice(chain, 200, { signingKeyVersion: 1 });
  addInvoice(chain, 300, { signingKeyVersion: 1, status: 2 });
  addInvoice(chain, 400, { signingKeyVersion: 2 });
  addInvoice(chain, 500, { merchant: PEER, payer: ME });
  const { rows } = await loadReceipts({ client: chain, lacre: LACRE, account: ME, deployBlock: 100n });
  assert.deepEqual(revocationImpact(rows, { algorithm: "ml-dsa-65", version: 1, active: false }), { blockedOpenInvoices: 1, stopsNewInvoices: false });
  assert.deepEqual(revocationImpact(rows, { algorithm: "ml-dsa-65", version: 2, active: true }), { blockedOpenInvoices: 1, stopsNewInvoices: true });
  assert.deepEqual(revocationImpact(rows, { algorithm: "x-wing", version: 1, active: true }), { blockedOpenInvoices: 0, stopsNewInvoices: true });
});

test("revokeKeyVersion sends revokeKey and confirms the revocation on our RPC", async () => {
  const chain = fakeChain();
  chain.versions[`${ME}/1`].push({ keyHash: id(1), blockNumber: 1n, revoked: false });
  const deps = { send: (tx) => chain.send(tx), rpc: chain, lacre: LACRE, account: ME, algorithm: "ml-dsa-65" };
  await revokeKeyVersion({ ...deps, version: 1 });
  const { functionName, args } = decodeFunctionData({ abi: lacreAbi, data: chain.sent[0].data });
  assert.equal(functionName, "revokeKey");
  assert.deepEqual(args, [1, 1]);
  await assert.rejects(revokeKeyVersion({ ...deps, version: 1 }), isControl("ALREADY_REVOKED"));
  await assert.rejects(revokeKeyVersion({ ...deps, version: 5 }), isControl("UNKNOWN_VERSION"));
  assert.equal(chain.sent.length, 1);
  const unconfirmed = fakeChain();
  unconfirmed.confirmWrites = false;
  unconfirmed.versions[`${ME}/0`].push({ keyHash: id(1), blockNumber: 1n, revoked: false });
  await assert.rejects(
    revokeKeyVersion({ send: (tx) => unconfirmed.send(tx), rpc: unconfirmed, lacre: LACRE, account: ME, algorithm: "x-wing", version: 1 }),
    isControl("NOT_CONFIRMED"),
  );
});

let xwing;
let mldsa;
before(async () => {
  xwing = await generateEncryptionKeyPair();
  mldsa = await generateSigningKeyPair();
});

const scope = { chainId: CHAIN_ID, contract: LACRE, account: ME };

async function vaultWithRegisteredKeys() {
  const vault = new Vault(new MemoryVaultStore());
  const prf = crypto.getRandomValues(new Uint8Array(32));
  await vault.createWithPasskey({ credentialId: crypto.getRandomValues(new Uint8Array(16)), prfOutputs: [prf.slice(), prf.slice()] });
  for (const pair of [xwing, mldsa]) {
    await vault.addKey({ ...scope, publicKey: serializePublicKey(pair.publicKey), secretKey: { ...pair.secretKey, bytes: pair.secretKey.bytes.slice() }, keyVersion: 1 });
  }
  return vault;
}

test("rotation adds one new key and goes through the backup check (rule A); a second rotation waits", async () => {
  const vault = await vaultWithRegisteredKeys();
  const newId = await startRotation(vault, scope, "x-wing");
  const keys = keysForScope(await vault.listKeys(), scope);
  assert.equal(keys.length, 3);
  assert.equal(keysStep(keys), "backup", "the Keys screen asks for a new backup first");
  const pending = keys.find((k) => k.id === newId);
  assert.equal(pending.keyVersion, 0);
  assert.equal(pending.algorithm, "x-wing");
  await assert.rejects(
    registerKey({ vault, send: async () => assert.fail("must not send"), rpc: {}, lacre: LACRE, sender: ME, key: pending }),
    (e) => e instanceof VaultError && e.code === "BACKUP_REQUIRED",
  );
  await assert.rejects(startRotation(vault, scope, "x-wing"), isControl("ROTATION_PENDING"));
});

test("old signing key versions are deleted from the vault only on request, and the active one stays", async () => {
  const vault = await vaultWithRegisteredKeys();
  const newer = await generateSigningKeyPair();
  await vault.addKey({ ...scope, publicKey: serializePublicKey(newer.publicKey), secretKey: newer.secretKey, keyVersion: 2 });
  assert.equal(await deleteOldSigningKeys(vault, scope, 2), 1);
  const left = keysForScope(await vault.listKeys(), scope)
    .map((k) => `${k.algorithm}/${k.keyVersion}`)
    .sort();
  assert.deepEqual(left, ["ml-dsa-65/2", "x-wing/1"]);
});

// ---------- cancelling ----------

test("cancelInvoice: only the merchant's own open invoice, confirmed as cancelled on our RPC", async () => {
  const chain = fakeChain();
  const mine = addInvoice(chain, 200);
  const theirs = addInvoice(chain, 300, { merchant: PEER, payer: ME });
  const paid = addInvoice(chain, 400, { status: 2 });
  const deps = { send: (tx) => chain.send(tx), rpc: chain, lacre: LACRE, account: ME };
  await cancelInvoice({ ...deps, invoiceId: mine });
  assert.equal(chain.invoices.get(mine).status, 3);
  await assert.rejects(cancelInvoice({ ...deps, invoiceId: theirs }), isControl("CANNOT_CANCEL"));
  await assert.rejects(cancelInvoice({ ...deps, invoiceId: paid }), isControl("CANNOT_CANCEL"));
  assert.equal(chain.sent.length, 1);
});

// ---------- mandates ----------

test("caps use the invoice amount parsing; the per-invoice cap can't exceed the daily cap", () => {
  assert.deepEqual(parseCaps({ perInvoice: "5", daily: "20.5" }), { perInvoiceCap: 5_000_000n, dailyCap: 20_500_000n });
  assert.throws(() => parseCaps({ perInvoice: "0.1", daily: "1e3" }), (e) => e.code === "AMOUNT_INVALID");
  assert.throws(() => parseCaps({ perInvoice: "30", daily: "20" }), isControl("CAPS_INVALID"));
});

test("expiry: a local date and time in the future", () => {
  const now = BigInt(Math.floor(new Date(2026, 11, 1, 12, 0).getTime() / 1000));
  assert.equal(parseExpiry("2026-12-31T23:30", now), BigInt(Math.floor(new Date(2026, 11, 31, 23, 30).getTime() / 1000)));
  for (const bad of ["2026-12-01T11:59", "2026-02-30T10:00", "2026-12-31", "tomorrow", ""]) {
    assert.throws(() => parseExpiry(bad, now), isControl("EXPIRY_INVALID"), bad);
  }
});

test("readAgent tells whether the agent accepted this owner, another owner, or nobody yet", async () => {
  const chain = fakeChain();
  assert.equal((await readAgent(chain, LACRE, AGENT, ME)).ownership, "not-accepted");
  chain.agents.set(AGENT, { owner: PEER, hasMandate: false, revoked: false });
  assert.equal((await readAgent(chain, LACRE, AGENT, ME)).ownership, "other-owner");
  chain.agents.set(AGENT, { owner: ME, hasMandate: false, revoked: false });
  const state = await readAgent(chain, LACRE, AGENT, ME);
  assert.equal(state.ownership, "owner");
  assert.equal(state.revoked, false);
  assert.equal(state.mandate, undefined);
});

test("mandate writes need an accepted, unrevoked agent and are confirmed on our RPC", async () => {
  const chain = fakeChain();
  const deps = { send: (tx) => chain.send(tx), rpc: chain, lacre: LACRE, owner: ME, agent: AGENT };
  const caps = { perInvoiceCap: 5_000_000n, dailyCap: 20_000_000n };
  await assert.rejects(setMandate({ ...deps, ...caps, expiresAt: chain.timestamp + 3600n }), isControl("AGENT_NOT_ACCEPTED"));
  assert.equal(chain.sent.length, 0);
  chain.agents.set(AGENT, { owner: ME, hasMandate: false, revoked: false });
  await setMandate({ ...deps, ...caps, expiresAt: chain.timestamp + 3600n });
  assert.equal((await readAgent(chain, LACRE, AGENT, ME)).mandate.dailyCap, 20_000_000n);
  await assert.rejects(setMandate({ ...deps, ...caps, expiresAt: chain.timestamp - 1n }), isControl("EXPIRY_INVALID"));
  await setMerchantAllowed({ ...deps, merchant: PEER, allowed: true });
  assert.equal((await readAgent(chain, LACRE, AGENT, ME, PEER)).merchantAllowed, true);
  await revokeMandate(deps);
  assert.equal((await readAgent(chain, LACRE, AGENT, ME)).revoked, true);
  await assert.rejects(setMerchantAllowed({ ...deps, merchant: PEER, allowed: false }), isControl("AGENT_REVOKED"));
  chain.agents.set(AGENT, { owner: PEER, hasMandate: false, revoked: false });
  await assert.rejects(revokeMandate(deps), isControl("AGENT_OTHER_OWNER"));
});

test("a mandate write that our RPC does not show afterwards is reported, not assumed", async () => {
  const chain = fakeChain();
  chain.confirmWrites = false;
  chain.agents.set(AGENT, { owner: ME, hasMandate: false, revoked: false });
  await assert.rejects(revokeMandate({ send: (tx) => chain.send(tx), rpc: chain, lacre: LACRE, owner: ME, agent: AGENT }), isControl("NOT_CONFIRMED"));
});
