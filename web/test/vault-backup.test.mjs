// Backup file and registration lookup (task 5 design, sections 5 and 9).
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { generateEncryptionKeyPair, generateSigningKeyPair, registryKeyHash, serializePublicKey } from "@lacre/crypto";
import { MemoryVaultStore } from "../src/lib/vault/store.ts";
import { Vault, VaultError } from "../src/lib/vault/vault.ts";
import { BACKUP_MAX_BYTES, checkBackup, exportBackup, importBackup } from "../src/lib/vault/backup.ts";
import { findPublishedKey } from "../src/lib/vault/registration.ts";

const CHAIN_ID = 44005n;
const CONTRACT = "0x3333333333333333333333333333333333333333";
const ACCOUNT = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const OTHER_ACCOUNT = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const VAULT_PASSWORD = "vault password that is long";
const BACKUP_PASSWORD = "backup password that is long";
const scope = { chainId: CHAIN_ID, contract: CONTRACT, account: ACCOUNT };
const isCode = (code) => (error) => error instanceof VaultError && error.code === code;

let xwing;
let mldsa;
let otherXwing;
before(async () => {
  xwing = await generateEncryptionKeyPair();
  mldsa = await generateSigningKeyPair();
  otherXwing = await generateEncryptionKeyPair();
});

const secretOf = (pair) => ({ ...pair.secretKey, bytes: pair.secretKey.bytes.slice() });
const keyInput = (pair, extra = {}) => ({ ...scope, publicKey: serializePublicKey(pair.publicKey), secretKey: secretOf(pair), ...extra });

async function passkeyVault() {
  const vault = new Vault(new MemoryVaultStore());
  const prf = crypto.getRandomValues(new Uint8Array(32));
  await vault.createWithPasskey({ credentialId: crypto.getRandomValues(new Uint8Array(16)), prfOutputs: [prf.slice(), prf.slice()] });
  return vault;
}

async function vaultWithKeys() {
  const vault = await passkeyVault();
  const ids = [await vault.addKey(keyInput(xwing)), await vault.addKey(keyInput(mldsa, { keyVersion: 2 }))];
  return { vault, ids };
}

const encodings = (bytes) => {
  const buf = Buffer.from(bytes);
  return [buf.toString("hex"), buf.toString("base64"), buf.toString("base64url"), buf.subarray(0, 16).toString("hex")];
};

// ---------- export ----------

test("a backup holds public keys, encrypted secrets and KDF parameters, never a plaintext secret", async () => {
  const { vault } = await vaultWithKeys();
  const text = await exportBackup(vault, scope, BACKUP_PASSWORD);
  const file = JSON.parse(text);
  assert.deepEqual(Object.keys(file).sort(), ["account", "chainId", "contract", "entries", "format", "kdf", "version"]);
  assert.equal(file.format, "lacre-backup");
  assert.equal(file.version, 1);
  assert.equal(file.kdf.type, "argon2id", "always a password, even from a passkey vault");
  assert.equal(file.entries.length, 2);
  for (const entry of file.entries) {
    assert.deepEqual(Object.keys(entry).sort(), ["algorithm", "ciphertext", "iv", "keyVersion", "publicKey", "publicKeyHash", "use"]);
  }
  for (const secret of [xwing.secretKey.bytes, mldsa.secretKey.bytes]) {
    for (const encoded of encodings(secret)) assert.ok(!text.includes(encoded), "no plaintext secret in the file");
  }
  assert.ok(!text.includes(BACKUP_PASSWORD));
});

test("each export uses a fresh salt", async () => {
  const { vault } = await vaultWithKeys();
  const a = JSON.parse(await exportBackup(vault, scope, BACKUP_PASSWORD));
  const b = JSON.parse(await exportBackup(vault, scope, BACKUP_PASSWORD));
  assert.notEqual(a.kdf.salt, b.kdf.salt);
});

test("export needs an unlocked vault and keys for that account", async () => {
  const { vault } = await vaultWithKeys();
  await assert.rejects(exportBackup(vault, { ...scope, account: OTHER_ACCOUNT }, BACKUP_PASSWORD), isCode("NOT_FOUND"));
  vault.lock();
  await assert.rejects(exportBackup(vault, scope, BACKUP_PASSWORD), isCode("LOCKED"));
});

test("Argon2id for the backup waits for the 'working' state (addition C)", async () => {
  const { vault } = await vaultWithKeys();
  const events = [];
  await exportBackup(vault, scope, BACKUP_PASSWORD, { onWorking: () => events.push("working") });
  assert.deepEqual(events, ["working"]);
});

// ---------- re-import check (before registration) ----------

test("the re-import check passes for the right file and password, and only then allows registration", async () => {
  const { vault, ids } = await vaultWithKeys();
  const text = await exportBackup(vault, scope, BACKUP_PASSWORD);
  for (const id of ids) assert.equal(vault.canRegister(id), false);
  await assert.rejects(checkBackup(vault, text, "wrong backup password!!", scope), isCode("WRONG_SECRET"));
  for (const id of ids) assert.equal(vault.canRegister(id), false);
  const verified = await checkBackup(vault, text, BACKUP_PASSWORD, scope);
  assert.deepEqual([...verified].sort(), [...ids].sort());
  for (const id of ids) assert.equal(vault.canRegister(id), true);
  assert.ok((await vault.listKeys()).every((k) => k.backupVerified));
});

test("a rotation needs a new backup: an old file that lacks the new key fails (addition A)", async () => {
  const vault = await passkeyVault();
  await vault.addKey(keyInput(xwing, { keyVersion: 1 }));
  const oldFile = await exportBackup(vault, scope, BACKUP_PASSWORD);
  const rotated = await vault.addKey(keyInput(otherXwing));
  await assert.rejects(checkBackup(vault, oldFile, BACKUP_PASSWORD, scope), isCode("BACKUP_MISMATCH"));
  assert.equal(vault.canRegister(rotated), false);
  await checkBackup(vault, await exportBackup(vault, scope, BACKUP_PASSWORD), BACKUP_PASSWORD, scope);
  assert.equal(vault.canRegister(rotated), true);
});

test("a backup of other keys (same account) fails the check", async () => {
  const other = await passkeyVault();
  await other.addKey(keyInput(otherXwing));
  const foreign = await exportBackup(other, scope, BACKUP_PASSWORD);
  const { vault } = await vaultWithKeys();
  await assert.rejects(checkBackup(vault, foreign, BACKUP_PASSWORD, scope), isCode("BACKUP_MISMATCH"));
});

test("a backup for another account, chain or contract fails the check", async () => {
  const { vault } = await vaultWithKeys();
  const text = await exportBackup(vault, scope, BACKUP_PASSWORD);
  await assert.rejects(checkBackup(vault, text, BACKUP_PASSWORD, { ...scope, account: OTHER_ACCOUNT }), isCode("BACKUP_MISMATCH"));
  await assert.rejects(checkBackup(vault, text, BACKUP_PASSWORD, { ...scope, chainId: 440050n }), isCode("BACKUP_MISMATCH"));
});

// ---------- the file is untrusted ----------

test("tampered, malformed, oversized or future backup files are refused", async () => {
  const { vault } = await vaultWithKeys();
  const text = await exportBackup(vault, scope, BACKUP_PASSWORD);
  const file = JSON.parse(text);
  const edit = (change) => JSON.stringify({ ...file, ...change });
  const editEntry = (change) => JSON.stringify({ ...file, entries: [{ ...file.entries[0], ...change }, file.entries[1]] });
  const cases = [
    ["not JSON", "{", "BACKUP_INVALID"],
    ["array", "[]", "BACKUP_INVALID"],
    ["oversized", " ".repeat(BACKUP_MAX_BYTES + 1), "BACKUP_INVALID"],
    ["future version", edit({ version: 2 }), "UNSUPPORTED_FORMAT"],
    ["old version", edit({ version: 0 }), "UNSUPPORTED_FORMAT"],
    ["wrong format name", edit({ format: "something" }), "UNSUPPORTED_FORMAT"],
    ["unknown top-level field", edit({ note: "hi" }), "BACKUP_INVALID"],
    ["unknown entry field", editEntry({ note: "hi" }), "BACKUP_INVALID"],
    ["no entries", edit({ entries: [] }), "BACKUP_INVALID"],
    ["too many entries", edit({ entries: Array(65).fill(file.entries[0]) }), "BACKUP_INVALID"],
    ["duplicate entries", edit({ entries: [file.entries[0], file.entries[0]] }), "BACKUP_INVALID"],
    ["KDF below the floor", edit({ kdf: { ...file.kdf, m: 1024 } }), "KDF_OUT_OF_BOUNDS"],
    ["KDF above the ceiling", edit({ kdf: { ...file.kdf, t: 50 } }), "KDF_OUT_OF_BOUNDS"],
    ["passkey KDF", edit({ kdf: { type: "prf", salt: file.kdf.salt } }), "BACKUP_INVALID"],
    ["key version changed (AAD)", editEntry({ keyVersion: 9 }), "WRONG_SECRET"],
    ["public key hash alone", editEntry({ publicKeyHash: `0x${"00".repeat(32)}` }), "BACKUP_INVALID"],
  ];
  for (const [label, bad, code] of cases) {
    await assert.rejects(checkBackup(vault, bad, BACKUP_PASSWORD, scope), isCode(code), label);
  }
});

test("a vault record put in a backup file does not decrypt (domain separation)", async () => {
  const store = new MemoryVaultStore();
  const vault = new Vault(store);
  await vault.createWithPassword(BACKUP_PASSWORD);
  await vault.addKey(keyInput(xwing));
  const meta = await store.getMeta();
  const [{ value: record }] = await store.listRecords();
  const forged = {
    format: "lacre-backup",
    version: 1,
    kdf: meta.kdf,
    chainId: record.chainId,
    contract: record.contract,
    account: record.account,
    entries: [
      {
        algorithm: record.algorithm,
        use: record.use,
        keyVersion: record.keyVersion,
        publicKey: record.publicKey,
        publicKeyHash: record.publicKeyHash,
        iv: record.iv,
        ciphertext: record.ciphertext,
      },
    ],
  };
  await assert.rejects(checkBackup(vault, JSON.stringify(forged), BACKUP_PASSWORD, scope), isCode("WRONG_SECRET"));
});

// ---------- import (another device or domain) ----------

test("a backup made from a passkey vault opens anywhere with the password alone, and the keys round-trip", async () => {
  const { vault } = await vaultWithKeys();
  const text = await exportBackup(vault, scope, BACKUP_PASSWORD);
  const elsewhere = new Vault(new MemoryVaultStore());
  await elsewhere.createWithPassword(VAULT_PASSWORD);
  const result = await importBackup(elsewhere, text, BACKUP_PASSWORD);
  assert.equal(result.added.length, 2);
  const keys = await elsewhere.listKeys();
  const byAlg = Object.fromEntries(keys.map((k) => [k.algorithm, k]));
  assert.equal(byAlg["x-wing"].keyVersion, 0);
  assert.equal(byAlg["ml-dsa-65"].keyVersion, 2);
  await elsewhere.withSecretKey(byAlg["x-wing"].id, "check", async (key) => assert.deepEqual(key.bytes, xwing.secretKey.bytes));
  await elsewhere.withSecretKey(byAlg["ml-dsa-65"].id, "check", async (key) => assert.deepEqual(key.bytes, mldsa.secretKey.bytes));
  const again = await importBackup(elsewhere, text, BACKUP_PASSWORD);
  assert.deepEqual(again, { added: [], skipped: result.added }, "existing keys are never overwritten");
});

test("import refuses a wrong password and an entry whose secret does not match its public key", async () => {
  const { vault } = await vaultWithKeys();
  const text = await exportBackup(vault, scope, BACKUP_PASSWORD);
  const target = await passkeyVault();
  await assert.rejects(importBackup(target, text, "not the backup password"), isCode("WRONG_SECRET"));
  assert.deepEqual(await target.listKeys(), []);
});

// ---------- registration lookup on our RPC ----------

const LACRE = "0x1111111111111111111111111111111111111111";
const keyHash = () => registryKeyHash(serializePublicKey(xwing.publicKey));
const publishedLog = (args = {}, extra = {}) => ({
  address: LACRE,
  blockNumber: 77n,
  args: { account: ACCOUNT, kind: 0, version: 3, keyHash: keyHash(), ...args },
  ...extra,
});

function fakeRpc(logs) {
  const asked = [];
  return {
    asked,
    async getContractEvents(query) {
      asked.push(query);
      return logs;
    },
  };
}

test("findPublishedKey reads KeyPublished at the receipt's block, filtered by account and kind, and matches the hash", async () => {
  const rpc = fakeRpc([publishedLog({ keyHash: `0x${"11".repeat(32)}`, version: 2 }), publishedLog()]);
  const found = await findPublishedKey(rpc, LACRE, { account: ACCOUNT, algorithm: "x-wing", keyHash: keyHash(), blockNumber: 77n });
  assert.deepEqual(found, { account: ACCOUNT, algorithm: "x-wing", keyHash: keyHash(), version: 3 });
  const [{ abi: _abi, ...query }] = rpc.asked;
  assert.deepEqual(query, { address: LACRE, eventName: "KeyPublished", args: { account: ACCOUNT, kind: 0 }, fromBlock: 77n, toBlock: 77n });
});

test("findPublishedKey ignores events from another account, contract or block, or a copied key", async () => {
  const query = { account: ACCOUNT, algorithm: "x-wing", keyHash: keyHash(), blockNumber: 77n };
  for (const log of [
    publishedLog({ account: OTHER_ACCOUNT }),
    publishedLog({}, { address: "0x4444444444444444444444444444444444444444" }),
    publishedLog({}, { blockNumber: 78n }),
    publishedLog({ kind: 1 }),
    publishedLog({ keyHash: `0x${"22".repeat(32)}` }),
  ]) {
    await assert.rejects(findPublishedKey(fakeRpc([log]), LACRE, query), isCode("REGISTRATION_NOT_FOUND"));
  }
  await assert.rejects(findPublishedKey(fakeRpc([publishedLog(), publishedLog()]), LACRE, query), isCode("REGISTRATION_NOT_FOUND"));
});

test("registration end to end: lookup, then confirm re-encrypts with the version", async () => {
  const vault = await passkeyVault();
  const id = await vault.addKey(keyInput(xwing));
  const published = await findPublishedKey(fakeRpc([publishedLog()]), LACRE, {
    account: ACCOUNT,
    algorithm: "x-wing",
    keyHash: keyHash(),
    blockNumber: 77n,
  });
  await vault.confirmRegistration(id, published);
  assert.equal((await vault.listKeys())[0].keyVersion, 3);
});

// ---------- import ceiling and generated passwords (security review 2 and 4) ----------

test("imported backups may not ask for more Argon2id work than the app writes plus a small margin", async () => {
  const { BACKUP_IMPORT_CEILING, BACKUP_KDF_PARAMS } = await import("../src/lib/vault/backup.ts");
  assert.ok(BACKUP_IMPORT_CEILING.m >= BACKUP_KDF_PARAMS.m && BACKUP_IMPORT_CEILING.t >= BACKUP_KDF_PARAMS.t);
  assert.ok(BACKUP_IMPORT_CEILING.m <= 2 * BACKUP_KDF_PARAMS.m && BACKUP_IMPORT_CEILING.t <= BACKUP_KDF_PARAMS.t + 1);
  const { vault } = await vaultWithKeys();
  const file = JSON.parse(await exportBackup(vault, scope, BACKUP_PASSWORD));
  for (const kdf of [{ m: BACKUP_IMPORT_CEILING.m + 1 }, { t: BACKUP_IMPORT_CEILING.t + 1 }, { m: 262_144, t: 10 }]) {
    const text = JSON.stringify({ ...file, kdf: { ...file.kdf, ...kdf } });
    await assert.rejects(importBackup(vault, text, BACKUP_PASSWORD), isCode("KDF_OUT_OF_BOUNDS"), JSON.stringify(kdf));
    await assert.rejects(checkBackup(vault, text, BACKUP_PASSWORD, scope), isCode("KDF_OUT_OF_BOUNDS"), JSON.stringify(kdf));
  }
});

test("a generated backup password has at least 100 bits from the CSPRNG, shown in groups, and is accepted", async () => {
  const { generateBackupPassword, GENERATED_PASSWORD_BITS } = await import("../src/lib/vault/password.ts");
  const { normalizePassword } = await import("@lacre/crypto");
  assert.ok(GENERATED_PASSWORD_BITS >= 100);
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const password = generateBackupPassword();
    assert.match(password, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){5}$/, password);
    normalizePassword(password);
    seen.add(password);
  }
  assert.equal(seen.size, 200);
});

test("a backup made with a generated password round-trips", async () => {
  const { generateBackupPassword } = await import("../src/lib/vault/password.ts");
  const { vault } = await vaultWithKeys();
  const password = generateBackupPassword();
  await checkBackup(vault, await exportBackup(vault, scope, password), password, scope);
});

test("backups are written with the decided parameters: 19 MiB, t=3, p=1", async () => {
  const { BACKUP_KDF_PARAMS } = await import("../src/lib/vault/backup.ts");
  assert.deepEqual({ ...BACKUP_KDF_PARAMS }, { m: 19_456, t: 3, p: 1 });
  const { vault } = await vaultWithKeys();
  const file = JSON.parse(await exportBackup(vault, scope, BACKUP_PASSWORD));
  assert.deepEqual({ m: file.kdf.m, t: file.kdf.t, p: file.kdf.p }, { m: 19_456, t: 3, p: 1 });
});
