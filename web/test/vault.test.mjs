// The vault (task 5 in docs/plans/step-6-web.md): record format and AAD, both unlock paths, zeroing,
// key use rules and registration. Browser-only parts (WebAuthn calls, IndexedDB) are in the task 10 e2e.
import assert from "node:assert/strict";
import { before, test } from "node:test";
import {
  ARGON2ID_FLOOR,
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  registryKeyHash,
  serializePublicKey,
} from "@lacre/crypto";
import { AAD_BYTES, encodeAad, MAGIC } from "../src/lib/vault/format.ts";
import { MemoryVaultStore } from "../src/lib/vault/store.ts";
import { Vault, VaultError } from "../src/lib/vault/vault.ts";
import { userVerified } from "../src/lib/vault/passkey.ts";

const CHAIN_ID = 44005n;
const CONTRACT = "0x3333333333333333333333333333333333333333";
const ACCOUNT = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const OTHER_ACCOUNT = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const PASSWORD = "correct horse battery staple";
const isCode = (code) => (error) => error instanceof VaultError && error.code === code;
const zeros = (bytes) => bytes.every((b) => b === 0);

let xwing;
let mldsa;
before(async () => {
  xwing = await generateEncryptionKeyPair();
  mldsa = await generateSigningKeyPair();
});

/** A fresh copy of a pair's secret, because addKey zeroes what it is given. */
const secretOf = (pair) => ({ ...pair.secretKey, bytes: pair.secretKey.bytes.slice() });
const keyInput = (pair, extra = {}) => ({
  chainId: CHAIN_ID,
  contract: CONTRACT,
  account: ACCOUNT,
  publicKey: serializePublicKey(pair.publicKey),
  secretKey: secretOf(pair),
  ...extra,
});

/** authenticatorData: 32-byte rpIdHash, flags, 4-byte counter. 0x05 = user present + user verified. */
const authData = (flags = 0x05) => {
  const bytes = new Uint8Array(37);
  bytes[32] = flags;
  return bytes;
};
const random32 = () => crypto.getRandomValues(new Uint8Array(32));

async function passwordVault(store = new MemoryVaultStore()) {
  const vault = new Vault(store);
  await vault.createWithPassword(PASSWORD);
  return { vault, store };
}

async function passkeyVault() {
  const store = new MemoryVaultStore();
  const vault = new Vault(store);
  const credentialId = crypto.getRandomValues(new Uint8Array(16));
  const prf = random32();
  await vault.createWithPasskey({ credentialId, prfOutputs: [prf.slice(), prf.slice()] });
  return { vault, store, credentialId, prf };
}

// ---------- AAD layout ----------

const header = {
  purpose: "vault",
  kdf: { type: "argon2id", m: 19_456, t: 2, p: 1, salt: new Uint8Array(16).fill(9) },
  credentialIdHash: new Uint8Array(32),
  chainId: CHAIN_ID,
  contract: CONTRACT,
  account: ACCOUNT,
  algorithm: "ml-dsa-65",
  keyVersion: 3,
  publicKeyHash: `0x${"ab".repeat(32)}`,
};

test("the AAD is the fixed 150-byte layout from the design", () => {
  const aad = encodeAad(header);
  assert.equal(aad.length, AAD_BYTES);
  assert.equal(AAD_BYTES, 150);
  assert.equal(new TextDecoder().decode(aad.slice(0, 8)), MAGIC);
  assert.equal(aad[8], 1, "format version");
  assert.equal(aad[9], 1, "purpose: vault record");
  assert.equal(aad[10], 2, "kdf: argon2id");
  assert.deepEqual([...aad.slice(11, 15)], [0, 0, 0x4c, 0x00], "m = 19456 KiB, big-endian");
  assert.equal(aad[15], 2);
  assert.equal(aad[16], 1);
  assert.deepEqual(aad.slice(17, 33), header.kdf.salt);
  assert.deepEqual([...aad.slice(33, 41)], [0, 0, 0, 0, 0, 0, 0xab, 0xe5], "chain id 44005");
  assert.equal(aad[81], 2, "algorithm: ML-DSA-65");
  assert.equal(aad[82], 1, "use: secret");
  assert.deepEqual([...aad.slice(83, 86)], [0, 0, 3], "key version");
  assert.deepEqual([...aad.slice(86, 118)], Array(32).fill(0xab));
});

test("every header field changes the AAD", () => {
  const base = encodeAad(header);
  const variants = [
    { purpose: "backup" },
    { purpose: "verifier" },
    { kdf: { ...header.kdf, m: 19_457 } },
    { kdf: { ...header.kdf, t: 3 } },
    { kdf: { ...header.kdf, salt: new Uint8Array(16) } },
    { kdf: { type: "prf", salt: header.kdf.salt } },
    { credentialIdHash: new Uint8Array(32).fill(1) },
    { chainId: 440050n },
    { contract: "0x4444444444444444444444444444444444444444" },
    { account: OTHER_ACCOUNT },
    { algorithm: "x-wing" },
    { keyVersion: 4 },
    { publicKeyHash: `0x${"cd".repeat(32)}` },
  ];
  for (const change of variants) assert.notDeepEqual(encodeAad({ ...header, ...change }), base, JSON.stringify(Object.keys(change)));
});

// ---------- password path ----------

test("a password vault unlocks with the right password only", async () => {
  const { vault, store } = await passwordVault();
  const id = await vault.addKey(keyInput(xwing));
  vault.lock();
  const reopened = new Vault(store);
  assert.equal(await reopened.state(), "locked");
  await assert.rejects(reopened.unlockWithPassword(`${PASSWORD}!`), isCode("WRONG_SECRET"));
  assert.equal(reopened.isUnlocked(), false);
  await reopened.unlockWithPassword(PASSWORD);
  assert.equal(await reopened.state(), "unlocked");
  await reopened.withSecretKey(id, "check", async (key) => assert.deepEqual(key.bytes, xwing.secretKey.bytes));
});

test("a wrong password is caught even before any key is stored", async () => {
  const { store } = await passwordVault();
  await assert.rejects(new Vault(store).unlockWithPassword(`${PASSWORD}?`), isCode("WRONG_SECRET"));
});

test("the same password unlocks whether typed composed or decomposed (NFKC)", async () => {
  const store = new MemoryVaultStore();
  await new Vault(store).createWithPassword("contraseña muy larga 1");
  await new Vault(store).unlockWithPassword("contraseña muy larga 1");
});

test("a password shorter than 15 code points is refused", async () => {
  await assert.rejects(new Vault(new MemoryVaultStore()).createWithPassword("🦊".repeat(14)), isCode("PASSWORD_TOO_SHORT"));
});

test("Argon2id waits for a rendered 'working' state (addition C)", async () => {
  const events = [];
  const vault = new Vault(new MemoryVaultStore(), {
    yieldToRender: async () => {
      events.push("yield");
    },
  });
  await vault.createWithPassword(PASSWORD, { onWorking: () => events.push("working") });
  assert.deepEqual(events, ["working", "yield"]);
});

test("KDF parameters in a stored vault below the floor are refused before Argon2id runs", async () => {
  const { store } = await passwordVault();
  const meta = await store.getMeta();
  await store.replaceMetaForTest({ ...meta, kdf: { ...meta.kdf, m: 1024 } });
  await assert.rejects(new Vault(store).unlockWithPassword(PASSWORD), isCode("KDF_OUT_OF_BOUNDS"));
});

test("a new password vault stores the decided parameters (the floor: 19 MiB, t=2, p=1), a 16-byte salt and no credential", async () => {
  const { store } = await passwordVault();
  const meta = await store.getMeta();
  assert.equal(meta.kdf.type, "argon2id");
  assert.deepEqual({ m: meta.kdf.m, t: meta.kdf.t, p: meta.kdf.p }, ARGON2ID_FLOOR);
  assert.equal(Buffer.from(meta.kdf.salt, "base64url").length, 16);
  assert.equal(meta.credentialId, undefined);
});

// ---------- passkey path ----------

test("a passkey vault unlocks with the same PRF output, from the same credential, with UV", async () => {
  const { store, credentialId, prf } = await passkeyVault();
  const vault = new Vault(store);
  assert.deepEqual(await vault.passkeyCredentialId(), credentialId);
  await vault.unlockWithPasskey({ rawId: credentialId.slice(), authenticatorData: authData(), prfOutput: prf.slice() });
  assert.equal(vault.isUnlocked(), true);
});

test("a wrong PRF output fails, and the PRF output given is zeroed either way", async () => {
  const { store, credentialId, prf } = await passkeyVault();
  const wrong = random32();
  await assert.rejects(
    new Vault(store).unlockWithPasskey({ rawId: credentialId.slice(), authenticatorData: authData(), prfOutput: wrong }),
    isCode("WRONG_SECRET"),
  );
  assert.ok(zeros(wrong));
  const right = prf.slice();
  await new Vault(store).unlockWithPasskey({ rawId: credentialId.slice(), authenticatorData: authData(), prfOutput: right });
  assert.ok(zeros(right));
});

test("an assertion without user verification, or from another credential, is refused before HKDF", async () => {
  const { store, credentialId, prf } = await passkeyVault();
  const noUv = prf.slice();
  await assert.rejects(
    new Vault(store).unlockWithPasskey({ rawId: credentialId.slice(), authenticatorData: authData(0x01), prfOutput: noUv }),
    isCode("UV_MISSING"),
  );
  assert.ok(zeros(noUv));
  await assert.rejects(
    new Vault(store).unlockWithPasskey({ rawId: random32(), authenticatorData: authData(), prfOutput: prf.slice() }),
    isCode("CREDENTIAL_MISMATCH"),
  );
  assert.equal(userVerified(new Uint8Array(10)), false, "too short to hold the flags byte");
  assert.equal(userVerified(authData(0x04)), true);
});

test("a password unlock on a passkey vault (and the reverse) is refused", async () => {
  const { store } = await passkeyVault();
  await assert.rejects(new Vault(store).unlockWithPassword(PASSWORD), isCode("WRONG_METHOD"));
  const { store: pwStore } = await passwordVault();
  await assert.rejects(
    new Vault(pwStore).unlockWithPasskey({ rawId: random32(), authenticatorData: authData(), prfOutput: random32() }),
    isCode("WRONG_METHOD"),
  );
  assert.equal(await new Vault(pwStore).passkeyCredentialId(), undefined);
});

test("passkey setup refuses two different PRF outputs and zeroes both", async () => {
  const a = random32();
  const b = random32();
  await assert.rejects(
    new Vault(new MemoryVaultStore()).createWithPasskey({ credentialId: random32(), prfOutputs: [a, b] }),
    isCode("PRF_UNSTABLE"),
  );
  assert.ok(zeros(a) && zeros(b));
});

test("a vault can't be created twice, and an empty store reports empty", async () => {
  const { store } = await passwordVault();
  await assert.rejects(new Vault(store).createWithPassword(PASSWORD), isCode("ALREADY_EXISTS"));
  const empty = new Vault(new MemoryVaultStore());
  assert.equal(await empty.state(), "empty");
  await assert.rejects(empty.unlockWithPassword(PASSWORD), isCode("NO_VAULT"));
});

// ---------- records: IVs, tampering, formats ----------

test("every encryption uses a fresh 12-byte IV", async () => {
  const { vault, store } = await passkeyVault();
  const ivs = new Set();
  for (let i = 0; i < 50; i++) await vault.addKey(keyInput(xwing, { account: `0x${(i + 1).toString(16).padStart(40, "0")}` }));
  for (const { value } of await store.listRecords()) {
    assert.equal(Buffer.from(value.iv, "base64url").length, 12);
    ivs.add(value.iv);
  }
  assert.equal(ivs.size, 50);
});

const flipFirst = (b64) => {
  const bytes = Buffer.from(b64, "base64url");
  bytes[0] ^= 1;
  return bytes.toString("base64url");
};
const flipLast = (b64) => {
  const bytes = Buffer.from(b64, "base64url");
  bytes[bytes.length - 1] ^= 1;
  return bytes.toString("base64url");
};

test("any change to a stored record is detected", async () => {
  const { vault, store } = await passkeyVault();
  const id = await vault.addKey(keyInput(mldsa));
  const [{ value: original }] = await store.listRecords();
  const otherKey = serializePublicKey(mldsa.publicKey).replace(/A/, "B");
  const tampered = [
    ["ciphertext byte", { ciphertext: flipFirst(original.ciphertext) }, "WRONG_SECRET"],
    ["GCM tag", { ciphertext: flipLast(original.ciphertext) }, "WRONG_SECRET"],
    ["IV byte", { iv: flipFirst(original.iv) }, "WRONG_SECRET"],
    ["key version (AAD)", { keyVersion: 7 }, "WRONG_SECRET"],
    ["chain id (AAD)", { chainId: "440050" }, "WRONG_SECRET"],
    ["contract (AAD)", { contract: "0x4444444444444444444444444444444444444444" }, "WRONG_SECRET"],
    ["account (AAD)", { account: OTHER_ACCOUNT }, "WRONG_SECRET"],
    ["public key with a matching hash (AAD)", { publicKey: otherKey, publicKeyHash: registryKeyHash(otherKey) }, "WRONG_SECRET"],
    ["public key hash alone", { publicKeyHash: `0x${"00".repeat(32)}` }, "TAMPERED"],
    ["algorithm", { algorithm: "x-wing" }, "TAMPERED"],
    ["IV length", { iv: Buffer.alloc(11).toString("base64url") }, "TAMPERED"],
    ["unknown field", { extra: 1 }, "TAMPERED"],
    ["not base64url", { ciphertext: "***" }, "TAMPERED"],
  ];
  for (const [label, change, code] of tampered) {
    await store.replaceRecordForTest(id, { ...original, ...change });
    await assert.rejects(vault.withSecretKey(id, "check", async () => assert.fail("must not run")), isCode(code), label);
  }
});

test("an old or unknown format is refused cleanly, without decrypting and without changing the data", async () => {
  const { vault, store } = await passkeyVault();
  const id = await vault.addKey(keyInput(xwing));
  const [{ value: original }] = await store.listRecords();
  for (const format of [0, 2, "1"]) {
    const old = { ...original, format };
    await store.replaceRecordForTest(id, old);
    let ran = false;
    await assert.rejects(
      vault.withSecretKey(id, "check", async () => {
        ran = true;
      }),
      isCode("UNSUPPORTED_FORMAT"),
    );
    assert.equal(ran, false);
    assert.deepEqual((await store.listRecords())[0].value, old, "stored data unchanged");
  }
  const meta = await store.getMeta();
  await store.replaceMetaForTest({ ...meta, format: 2 });
  await assert.rejects(new Vault(store).state(), isCode("UNSUPPORTED_FORMAT"));
});

// ---------- zeroing and lock ----------

test("the secret handed to an operation is zeroed after it, on success and on error", async () => {
  const { vault } = await passkeyVault();
  const id = await vault.addKey(keyInput(mldsa));
  let seen;
  await vault.withSecretKey(id, "check", async (key) => {
    seen = key.bytes;
    assert.equal(key.bytes.length, 4032);
    assert.equal(key.algorithm, "ml-dsa-65");
    assert.equal(key.use, "secret");
    assert.ok(!zeros(key.bytes));
  });
  assert.ok(zeros(seen));
  await assert.rejects(
    vault.withSecretKey(id, "check", async (key) => {
      seen = key.bytes;
      throw new Error("boom");
    }),
    /boom/,
  );
  assert.ok(zeros(seen));
});

test("addKey zeroes the secret it was given, and checks its length", async () => {
  const { vault } = await passkeyVault();
  const input = keyInput(xwing);
  await vault.addKey(input);
  assert.ok(zeros(input.secretKey.bytes));
  const short = keyInput(xwing);
  short.secretKey = { ...short.secretKey, bytes: new Uint8Array(31) };
  await assert.rejects(vault.addKey(short), isCode("TAMPERED"));
});

test("lock zeroes a secret still in use and drops the key; locked operations are refused", async () => {
  const { vault } = await passkeyVault();
  const id = await vault.addKey(keyInput(xwing));
  let seen;
  await vault.withSecretKey(id, "check", async (key) => {
    seen = key.bytes;
    vault.lock();
    assert.ok(zeros(key.bytes), "zeroed by lock while the operation was still running");
  });
  assert.ok(zeros(seen));
  assert.equal(vault.isUnlocked(), false);
  await assert.rejects(vault.withSecretKey(id, "check", async () => {}), isCode("LOCKED"));
  await assert.rejects(vault.addKey(keyInput(xwing)), isCode("LOCKED"));
});

// ---------- key use rules ----------

test("decrypt needs a registered X-Wing key; sign needs the active ML-DSA-65 version", async () => {
  const { vault } = await passkeyVault();
  const enc = await vault.addKey(keyInput(xwing, { keyVersion: 2 }));
  const sig = await vault.addKey(keyInput(mldsa, { keyVersion: 3 }));
  const pending = await vault.addKey(keyInput(xwing, { account: OTHER_ACCOUNT }));
  await vault.withSecretKey(enc, "decrypt", async () => {});
  await vault.withSecretKey(sig, "sign", async () => {}, { activeVersion: 3 });
  await assert.rejects(vault.withSecretKey(sig, "sign", async () => {}, { activeVersion: 4 }), isCode("NOT_ACTIVE"));
  await assert.rejects(vault.withSecretKey(sig, "sign", async () => {}), isCode("NOT_ACTIVE"));
  await assert.rejects(vault.withSecretKey(enc, "sign", async () => {}, { activeVersion: 2 }), isCode("WRONG_USE"));
  await assert.rejects(vault.withSecretKey(sig, "decrypt", async () => {}), isCode("WRONG_USE"));
  await assert.rejects(vault.withSecretKey(pending, "decrypt", async () => {}), isCode("NOT_ACTIVE"));
  await assert.rejects(vault.withSecretKey("nope", "check", async () => {}), isCode("NOT_FOUND"));
});

test("listKeys returns public data only", async () => {
  const { vault } = await passkeyVault();
  await vault.addKey(keyInput(xwing));
  const [info] = await vault.listKeys();
  assert.deepEqual(Object.keys(info).sort(), [
    "account",
    "algorithm",
    "backupVerified",
    "chainId",
    "contract",
    "id",
    "keyVersion",
    "publicKey",
    "publicKeyHash",
  ]);
  assert.equal(info.keyVersion, 0);
  assert.equal(info.backupVerified, false);
  assert.equal(vault.canRegister(info.id), false, "no registration before the backup check");
});

// ---------- registration: version 0 to the on-chain version ----------

test("confirmRegistration re-encrypts with the on-chain version and a new IV, only for a matching key", async () => {
  const { vault, store } = await passkeyVault();
  const id = await vault.addKey(keyInput(xwing));
  const [{ value: before }] = await store.listRecords();
  const keyHash = registryKeyHash(serializePublicKey(xwing.publicKey));
  const published = { account: ACCOUNT, algorithm: "x-wing", keyHash, version: 4 };
  for (const wrong of [
    { keyHash: `0x${"00".repeat(32)}` },
    { account: OTHER_ACCOUNT },
    { algorithm: "ml-dsa-65" },
    { version: 0 },
  ]) {
    await assert.rejects(vault.confirmRegistration(id, { ...published, ...wrong }), isCode("REGISTRATION_MISMATCH"), JSON.stringify(wrong));
  }
  await vault.confirmRegistration(id, published);
  const [{ value: after }] = await store.listRecords();
  assert.equal(after.keyVersion, 4);
  assert.notEqual(after.iv, before.iv);
  await vault.withSecretKey(id, "decrypt", async (key) => assert.deepEqual(key.bytes, xwing.secretKey.bytes));
  await assert.rejects(vault.confirmRegistration(id, { ...published, version: 5 }), isCode("REGISTRATION_MISMATCH"), "only a version-0 key is confirmed");
});

test("a write based on a stale read is refused (two tabs)", async () => {
  const { vault, store } = await passkeyVault();
  const id = await vault.addKey(keyInput(xwing));
  const keyHash = registryKeyHash(serializePublicKey(xwing.publicKey));
  const [{ value }] = await store.listRecords();
  store.beforeNextWriteForTest(() => store.replaceRecordForTest(id, { ...value, iv: Buffer.alloc(12, 1).toString("base64url") }));
  await assert.rejects(vault.confirmRegistration(id, { account: ACCOUNT, algorithm: "x-wing", keyHash, version: 1 }), isCode("CONFLICT"));
});

test("adding the same key twice is refused", async () => {
  const { vault } = await passkeyVault();
  await vault.addKey(keyInput(xwing));
  await assert.rejects(vault.addKey(keyInput(xwing)), isCode("CONFLICT"));
});

test("deleteKey removes a record, and only when unlocked", async () => {
  const { vault } = await passkeyVault();
  const id = await vault.addKey(keyInput(mldsa, { keyVersion: 1 }));
  await vault.deleteKey(id);
  assert.deepEqual(await vault.listKeys(), []);
  vault.lock();
  await assert.rejects(vault.deleteKey(id), isCode("LOCKED"));
});

// ---------- lock during an operation (security review 3) ----------

test("an unlock still running when lock() is called does not leave the vault unlocked", async () => {
  const { store } = await passwordVault();
  const vault = new Vault(store);
  const pending = vault.unlockWithPassword(PASSWORD);
  vault.lock();
  await assert.rejects(pending, isCode("LOCKED"));
  assert.equal(vault.isUnlocked(), false);
});

test("a key use that started before lock() never reaches its callback", async () => {
  const { vault } = await passkeyVault();
  const id = await vault.addKey(keyInput(xwing));
  let ran = false;
  const pending = vault.withSecretKey(id, "check", async () => {
    ran = true;
  });
  vault.lock();
  await assert.rejects(pending, isCode("LOCKED"));
  assert.equal(ran, false);
});

test("prfOutputBytes copies exactly the view it is given (byteOffset and byteLength)", async () => {
  const { prfOutputBytes } = await import("../src/lib/vault/passkey.ts");
  const buffer = new Uint8Array(64).map((_, i) => i).buffer;
  assert.deepEqual([...prfOutputBytes(new Uint8Array(buffer, 16, 32))], Array.from({ length: 32 }, (_, i) => i + 16));
  assert.deepEqual([...prfOutputBytes(buffer.slice(0, 32))], Array.from({ length: 32 }, (_, i) => i));
  assert.equal(prfOutputBytes(new Uint8Array(buffer, 0, 31)), undefined);
  assert.equal(prfOutputBytes(undefined), undefined);
});
