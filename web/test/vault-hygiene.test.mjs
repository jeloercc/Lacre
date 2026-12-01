// Auto-lock (design section 6, user decision 4) and the rule that secrets never reach logs or errors.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { generateEncryptionKeyPair, generateSigningKeyPair, serializePublicKey } from "@lacre/crypto";
import { ACTIVITY_EVENTS, IDLE_LOCK_MS, installAutoLock } from "../src/lib/vault/autolock.ts";
import { MemoryVaultStore } from "../src/lib/vault/store.ts";
import { Vault, VaultError } from "../src/lib/vault/vault.ts";
import { checkBackup, exportBackup, importBackup } from "../src/lib/vault/backup.ts";

// ---------- auto-lock ----------

/** Fake timers: `advance(ms)` runs what is due. */
function fakeTimers() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    advance(ms) {
      now += ms;
      for (const [id, t] of [...timers]) {
        if (t.at <= now) {
          timers.delete(id);
          t.fn();
        }
      }
    },
    pending: () => timers.size,
  };
}

function setup() {
  const win = new EventTarget();
  const doc = new EventTarget();
  const timers = fakeTimers();
  let locks = 0;
  const uninstall = installAutoLock(() => locks++, { window: win, document: doc, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  return { win, doc, timers, uninstall, locks: () => locks };
}

const pageEvent = (type, persisted) => Object.assign(new Event(type), { persisted });

test("locks after 5 minutes without input; any input restarts the clock", () => {
  const { win, timers, locks } = setup();
  assert.equal(IDLE_LOCK_MS, 5 * 60 * 1000);
  timers.advance(IDLE_LOCK_MS - 1);
  assert.equal(locks(), 0);
  win.dispatchEvent(new Event("keydown"));
  timers.advance(IDLE_LOCK_MS - 1);
  assert.equal(locks(), 0, "the keydown restarted the clock");
  timers.advance(1);
  assert.equal(locks(), 1);
  for (const type of ACTIVITY_EVENTS) assert.ok(["pointerdown", "keydown", "wheel", "touchstart"].includes(type));
});

test("locks on pagehide and on freeze", () => {
  const { win, doc, locks } = setup();
  win.dispatchEvent(pageEvent("pagehide", true));
  assert.equal(locks(), 1);
  doc.dispatchEvent(new Event("freeze"));
  assert.equal(locks(), 2);
});

test("switching tabs (visibilitychange) does not lock", () => {
  const { win, doc, locks } = setup();
  doc.dispatchEvent(new Event("visibilitychange"));
  win.dispatchEvent(new Event("visibilitychange"));
  win.dispatchEvent(new Event("blur"));
  assert.equal(locks(), 0);
});

test("a page restored from the back/forward cache comes back locked", () => {
  const { win, locks } = setup();
  win.dispatchEvent(pageEvent("pageshow", false));
  assert.equal(locks(), 0, "a normal load is not a restore");
  win.dispatchEvent(pageEvent("pageshow", true));
  assert.equal(locks(), 1);
});

test("uninstall removes every listener and the timer", () => {
  const { win, doc, timers, uninstall, locks } = setup();
  uninstall();
  win.dispatchEvent(pageEvent("pagehide", false));
  doc.dispatchEvent(new Event("freeze"));
  timers.advance(IDLE_LOCK_MS * 2);
  assert.equal(locks(), 0);
  assert.equal(timers.pending(), 0);
});

// ---------- no secrets in logs or errors ----------

const vaultDir = join(fileURLToPath(new URL("..", import.meta.url)), "src/lib/vault");

test("the vault code never calls console", () => {
  for (const name of readdirSync(vaultDir)) {
    const source = readFileSync(join(vaultDir, name), "utf8");
    assert.ok(!/\bconsole\s*\./.test(source), `${name} must not call console`);
  }
});

test("no secret byte reaches the console or an error, across every operation and failure", async () => {
  const output = [];
  const methods = ["log", "info", "warn", "error", "debug", "trace"];
  const saved = Object.fromEntries(methods.map((m) => [m, console[m]]));
  for (const m of methods) console[m] = (...args) => output.push(args.map(String).join(" "));
  const errors = [];
  const attempt = async (promise) => {
    try {
      await promise;
    } catch (error) {
      errors.push(error);
    }
  };
  const xwing = await generateEncryptionKeyPair();
  const mldsa = await generateSigningKeyPair();
  const secrets = [xwing.secretKey.bytes.slice(), mldsa.secretKey.bytes.slice()];
  const scope = { chainId: 44005n, contract: "0x3333333333333333333333333333333333333333", account: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" };
  try {
    const store = new MemoryVaultStore();
    const vault = new Vault(store);
    await vault.createWithPassword("a long enough vault password");
    const ids = [];
    for (const pair of [xwing, mldsa]) {
      ids.push(await vault.addKey({ ...scope, publicKey: serializePublicKey(pair.publicKey), secretKey: { ...pair.secretKey, bytes: pair.secretKey.bytes.slice() } }));
    }
    const backup = await exportBackup(vault, scope, "a long enough backup password");
    await attempt(checkBackup(vault, backup, "the wrong backup password", scope));
    await attempt(checkBackup(vault, backup.replace(/"keyVersion":0/, '"keyVersion":5'), "a long enough backup password", scope));
    await attempt(importBackup(vault, "{", "a long enough backup password"));
    await attempt(vault.withSecretKey(ids[0], "sign", async () => {}, { activeVersion: 1 }));
    await attempt(vault.withSecretKey(ids[1], "check", async () => {
      throw new Error("operation failed");
    }));
    const [{ value }] = await store.listRecords();
    await store.replaceRecordForTest(ids[0], { ...value, iv: Buffer.alloc(12).toString("base64url") });
    await attempt(vault.withSecretKey(ids[0], "check", async () => {}));
    vault.lock();
    await attempt(new Vault(store).unlockWithPassword("the wrong vault password"));
    await attempt(new Vault(store).unlockWithPassword("short"));
  } finally {
    Object.assign(console, saved);
  }
  assert.ok(errors.length >= 6);
  const text = [
    ...output,
    ...errors.flatMap((e) => [String(e?.message), String(e?.stack), String(e?.cause ?? "")]),
  ].join("\n");
  for (const secret of secrets) {
    const buf = Buffer.from(secret);
    for (const encoded of [buf.toString("hex"), buf.toString("base64"), buf.toString("base64url"), buf.subarray(0, 12).toString("hex")]) {
      assert.ok(!text.includes(encoded), "a secret leaked into logs or errors");
    }
  }
  for (const error of errors.filter((e) => e instanceof VaultError)) assert.equal(error.cause, undefined, "vault errors carry no cause");
});
