// The Keys screen's logic (task 6): which step comes next, key generation, and registration
// (backup check first, publishKey from the key's own account, version from our RPC).
import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFunctionData, hexToString } from "viem";
import { lacreAbi } from "@aevum-kit/aevum";
import { registryKeyHash } from "@lacre/crypto";
import { MemoryVaultStore } from "../src/lib/vault/store.ts";
import { Vault, VaultError } from "../src/lib/vault/vault.ts";
import { checkBackup, exportBackup, importBackup } from "../src/lib/vault/backup.ts";
import {
  backupFileName,
  findRegisteredVersion,
  generateKeys,
  keysForScope,
  keysStep,
  publishKeyRequest,
  reconcileRestoredKeys,
  registerKey,
} from "../src/lib/keys/flow.ts";

const LACRE = "0x1111111111111111111111111111111111111111";
const ACCOUNT = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const OTHER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const scope = { chainId: 44005n, contract: LACRE, account: ACCOUNT };
const BACKUP_PASSWORD = "backup password that is long";
const isCode = (code) => (error) => error instanceof VaultError && error.code === code;

async function unlockedVault() {
  const vault = new Vault(new MemoryVaultStore());
  const prf = crypto.getRandomValues(new Uint8Array(32));
  await vault.createWithPasskey({ credentialId: crypto.getRandomValues(new Uint8Array(16)), prfOutputs: [prf.slice(), prf.slice()] });
  return vault;
}

/** A chain stand-in: publishKey assigns versions like the registry and emits KeyPublished. */
function fakeChain() {
  const versions = { 0: [], 1: [] };
  const logs = [];
  let block = 100n;
  const sent = [];
  return {
    sent,
    async send(tx) {
      sent.push(tx);
      const { args } = decodeFunctionData({ abi: lacreAbi, data: tx.data });
      const [kind, publicKey] = args;
      const keyHash = registryKeyHash(hexToString(publicKey));
      versions[kind].push(keyHash);
      block += 1n;
      logs.push({ address: LACRE, blockNumber: block, args: { account: ACCOUNT, kind, version: versions[kind].length, keyHash } });
      return { blockNumber: block, status: "success" };
    },
    rpc: {
      async getContractEvents({ args, fromBlock }) {
        return logs.filter((l) => l.blockNumber === fromBlock && l.args.kind === args.kind);
      },
      async readContract({ functionName, args }) {
        const [account, kind, version] = args;
        const list = account.toLowerCase() === ACCOUNT.toLowerCase() ? versions[kind] : [];
        if (functionName === "activeKey") return [list.length, false];
        if (functionName === "keyVersion") return { keyHash: list[version - 1], blockNumber: 1n, revoked: false };
        throw new Error(`unexpected ${functionName}`);
      },
    },
  };
}

const depsFor = (vault, chain, extra = {}) => ({ vault, send: (tx) => chain.send(tx), rpc: chain.rpc, lacre: LACRE, sender: ACCOUNT, ...extra });

test("the steps: generate, then back up and check, then register, then done", async () => {
  const vault = await unlockedVault();
  const chain = fakeChain();
  assert.equal(keysStep(keysForScope(await vault.listKeys(), scope)), "generate");
  await generateKeys(vault, scope);
  const keys = keysForScope(await vault.listKeys(), scope);
  assert.deepEqual(keys.map((k) => k.algorithm).sort(), ["ml-dsa-65", "x-wing"]);
  assert.ok(keys.every((k) => k.keyVersion === 0));
  assert.equal(keysStep(keys), "backup");
  await checkBackup(vault, await exportBackup(vault, scope, BACKUP_PASSWORD), BACKUP_PASSWORD, scope);
  assert.equal(keysStep(keysForScope(await vault.listKeys(), scope)), "register");
  for (const key of keysForScope(await vault.listKeys(), scope)) await registerKey({ ...depsFor(vault, chain), key });
  const registered = keysForScope(await vault.listKeys(), scope);
  assert.deepEqual(registered.map((k) => k.keyVersion), [1, 1]);
  assert.equal(keysStep(registered), "done");
});

test("keysForScope keeps only this chain, contract and account", async () => {
  const vault = await unlockedVault();
  await generateKeys(vault, scope);
  await generateKeys(vault, { ...scope, account: OTHER });
  assert.equal(keysForScope(await vault.listKeys(), scope).length, 2);
  assert.equal(keysForScope(await vault.listKeys(), { ...scope, chainId: 440050n }).length, 0);
});

test("publishKeyRequest calls publishKey(kind, UTF-8 bytes of the serialized key) on Lacre", async () => {
  const vault = await unlockedVault();
  await generateKeys(vault, scope);
  for (const key of await vault.listKeys()) {
    const tx = publishKeyRequest(LACRE, key);
    assert.equal(tx.to, LACRE);
    const { functionName, args } = decodeFunctionData({ abi: lacreAbi, data: tx.data });
    assert.equal(functionName, "publishKey");
    assert.equal(args[0], key.algorithm === "x-wing" ? 0 : 1);
    assert.equal(hexToString(args[1]), key.publicKey);
  }
});

test("registration is refused before the backup check, and from another account", async () => {
  const vault = await unlockedVault();
  const chain = fakeChain();
  await generateKeys(vault, scope);
  const [key] = keysForScope(await vault.listKeys(), scope);
  await assert.rejects(registerKey({ ...depsFor(vault, chain), key }), isCode("BACKUP_REQUIRED"));
  await checkBackup(vault, await exportBackup(vault, scope, BACKUP_PASSWORD), BACKUP_PASSWORD, scope);
  await assert.rejects(registerKey({ ...depsFor(vault, chain, { sender: OTHER }), key }), isCode("REGISTRATION_MISMATCH"));
  assert.equal(chain.sent.length, 0, "nothing was sent");
});

test("a key that is already registered is not published again", async () => {
  const vault = await unlockedVault();
  const chain = fakeChain();
  await generateKeys(vault, scope);
  await checkBackup(vault, await exportBackup(vault, scope, BACKUP_PASSWORD), BACKUP_PASSWORD, scope);
  const [key] = keysForScope(await vault.listKeys(), scope);
  await registerKey({ ...depsFor(vault, chain), key });
  const updated = keysForScope(await vault.listKeys(), scope).find((k) => k.id === key.id);
  await assert.rejects(registerKey({ ...depsFor(vault, chain), key: updated }), isCode("REGISTRATION_MISMATCH"));
  assert.equal(chain.sent.length, 1);
});

test("a restored key backed up before registration gets its version from registry storage", async () => {
  const vault = await unlockedVault();
  const chain = fakeChain();
  await generateKeys(vault, scope);
  const backup = await exportBackup(vault, scope, BACKUP_PASSWORD);
  await checkBackup(vault, backup, BACKUP_PASSWORD, scope);
  for (const key of keysForScope(await vault.listKeys(), scope)) await registerKey({ ...depsFor(vault, chain), key });
  // On another device: the backup still says version 0.
  const restored = await unlockedVault();
  await importBackup(restored, backup, BACKUP_PASSWORD);
  assert.ok(keysForScope(await restored.listKeys(), scope).every((k) => k.keyVersion === 0));
  assert.equal(await reconcileRestoredKeys(restored, chain.rpc, LACRE, scope), 2);
  assert.deepEqual(keysForScope(await restored.listKeys(), scope).map((k) => k.keyVersion), [1, 1]);
  assert.equal(await reconcileRestoredKeys(restored, chain.rpc, LACRE, scope), 0, "nothing left to reconcile");
});

test("findRegisteredVersion returns undefined for a key that was never published", async () => {
  const chain = fakeChain();
  const keyHash = `0x${"ab".repeat(32)}`;
  assert.equal(await findRegisteredVersion(chain.rpc, LACRE, { account: ACCOUNT, algorithm: "x-wing", keyHash }), undefined);
});

test("backup file names carry a short account and the date, nothing else", () => {
  assert.equal(backupFileName(ACCOUNT, new Date("2026-12-01T10:00:00Z")), "lacre-backup-0x7099-79C8-2026-12-01.json");
});

test("a stale copy of a key that another tab already registered is refused before anything is sent", async () => {
  const vault = await unlockedVault();
  const chain = fakeChain();
  await generateKeys(vault, scope);
  await checkBackup(vault, await exportBackup(vault, scope, BACKUP_PASSWORD), BACKUP_PASSWORD, scope);
  const stale = keysForScope(await vault.listKeys(), scope);
  // "Another tab" registers both keys; this tab still holds the version-0 copies.
  for (const key of stale) await registerKey({ ...depsFor(vault, chain), key });
  const sentBefore = chain.sent.length;
  for (const key of stale) await assert.rejects(registerKey({ ...depsFor(vault, chain), key }), isCode("CONFLICT"));
  assert.equal(chain.sent.length, sentBefore, "no second publishKey");
});

test("a key the registry already shows as this account's active key is adopted, not published again", async () => {
  const vault = await unlockedVault();
  const chain = fakeChain();
  await generateKeys(vault, scope);
  const backup = await exportBackup(vault, scope, BACKUP_PASSWORD);
  await checkBackup(vault, backup, BACKUP_PASSWORD, scope);
  for (const key of keysForScope(await vault.listKeys(), scope)) await registerKey({ ...depsFor(vault, chain), key });
  // The same backup restored on another device: version 0 there, already registered on-chain.
  const other = await unlockedVault();
  await importBackup(other, backup, BACKUP_PASSWORD);
  await checkBackup(other, backup, BACKUP_PASSWORD, scope);
  const sentBefore = chain.sent.length;
  for (const key of keysForScope(await other.listKeys(), scope)) {
    assert.equal(await registerKey({ ...depsFor(other, chain), key }), 1);
  }
  assert.equal(chain.sent.length, sentBefore, "nothing was published");
  assert.deepEqual(keysForScope(await other.listKeys(), scope).map((k) => k.keyVersion), [1, 1]);
});
