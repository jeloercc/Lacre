// Task 2: the agent's config and the checks on its key files (decisions A and B in docs/plans/step-7-agent.md).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { AgentSetupError, checkPrivateFile, withXwingSecret } from "../src/files.ts";
import { loadConfig } from "../src/config.ts";

const ACCOUNT = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const LACRE = "0x1111111111111111111111111111111111111111";
const isCode = (code: string) => (error: unknown) => error instanceof AgentSetupError && error.code === code;

let dir: string;
const file = (name: string, content: string | Uint8Array = "x", mode = 0o600): string => {
  const path = join(dir, name);
  writeFileSync(path, content);
  chmodSync(path, mode);
  return path;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lacre-agent-"));
  chmodSync(dir, 0o700);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function writeConfig(extra: Record<string, unknown> = {}, mode = 0o600): string {
  const config = {
    network: "fork",
    account: ACCOUNT,
    lacre: LACRE,
    evmKeystore: file("agent-evm.keystore", "{}"),
    evmPasswordFile: file("agent-evm.password", "pw"),
    xwingSecretKeyFile: file("agent-xwing.key", new Uint8Array(32).fill(1)),
    ...extra,
  };
  return file("agent.json", JSON.stringify(config), mode);
}

// ---------- private files ----------

test("a private file must be absolute, a regular file (not a symlink), and readable only by its owner", () => {
  checkPrivateFile(file("ok", "x", 0o600), "test file");
  checkPrivateFile(file("ok-ro", "x", 0o400), "test file");
  assert.throws(() => checkPrivateFile(file("open", "x", 0o644), "test file"), isCode("TOO_OPEN"));
  assert.throws(() => checkPrivateFile(file("group", "x", 0o640), "test file"), isCode("TOO_OPEN"));
  assert.throws(() => checkPrivateFile("relative/path", "test file"), isCode("NOT_ABSOLUTE"));
  assert.throws(() => checkPrivateFile(join(dir, "missing"), "test file"), isCode("MISSING"));
  const link = join(dir, "link");
  symlinkSync(file("target"), link);
  assert.throws(() => checkPrivateFile(link, "test file"), isCode("SYMLINK"));
  assert.throws(() => checkPrivateFile(dir, "test file"), isCode("NOT_A_FILE"));
});

test("the folder holding a private file must be closed to group and others", () => {
  const path = file("ok");
  chmodSync(dir, 0o755);
  assert.throws(() => checkPrivateFile(path, "test file"), isCode("FOLDER_TOO_OPEN"));
});

test("errors name the file's role but never contain its contents", () => {
  const path = file("secret", "super-secret-password", 0o644);
  assert.throws(
    () => checkPrivateFile(path, "EVM password file"),
    (error: unknown) =>
      error instanceof AgentSetupError && !error.message.includes("super-secret-password") && /EVM password file/.test(error.message),
  );
});

// ---------- the X-Wing key ----------

test("the X-Wing key is read as 32 raw bytes for one use and zeroed after, also on error", async () => {
  const path = file("agent-xwing.key", new Uint8Array(32).fill(7));
  let seen: Uint8Array | undefined;
  const result = await withXwingSecret(path, async (key) => {
    assert.equal(key.algorithm, "x-wing");
    assert.equal(key.use, "secret");
    assert.deepEqual([...key.bytes], Array(32).fill(7));
    seen = key.bytes;
    return "done";
  });
  assert.equal(result, "done");
  assert.ok(seen && seen.every((b) => b === 0));
  await assert.rejects(
    withXwingSecret(path, async (key) => {
      seen = key.bytes;
      throw new Error("boom");
    }),
    /boom/,
  );
  assert.ok(seen.every((b) => b === 0));
});

test("an X-Wing key file of the wrong length, a string token, or too open is refused before use", async () => {
  await assert.rejects(withXwingSecret(file("short", new Uint8Array(31)), async () => assert.fail()), isCode("KEY_LENGTH"));
  await assert.rejects(withXwingSecret(file("token", "pqcv1.x-wing.secret.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"), async () => assert.fail()), isCode("KEY_LENGTH"));
  await assert.rejects(withXwingSecret(file("open", new Uint8Array(32), 0o644), async () => assert.fail()), isCode("TOO_OPEN"));
});

// ---------- config ----------

test("a fork config gives the fork's chain and RPC, and every key file passes the checks", () => {
  const config = loadConfig(writeConfig());
  assert.equal(config.network, "fork");
  assert.equal(config.chainId, 440050);
  assert.equal(config.rpcUrl, "http://127.0.0.1:8555");
  assert.equal(config.account, ACCOUNT);
  assert.equal(config.lacre, LACRE);
  assert.equal(config.tusd8, "0x456569838f1d43009A91ebA4263147Afd7233483");
});

test("the config must have exactly the expected fields, with checksummed addresses", () => {
  assert.throws(() => loadConfig(writeConfig({ extra: 1 })), isCode("CONFIG_INVALID"));
  assert.throws(() => loadConfig(writeConfig({ account: ACCOUNT.toLowerCase() })), isCode("CONFIG_INVALID"));
  assert.throws(() => loadConfig(writeConfig({ network: "mainnet" })), isCode("CONFIG_INVALID"));
  assert.throws(() => loadConfig(writeConfig({ lacre: undefined })), isCode("CONFIG_INVALID"));
  assert.throws(() => loadConfig(writeConfig({ evmKeystore: 5 })), isCode("CONFIG_INVALID"));
  assert.throws(() => loadConfig(writeConfig({ account: "0xnot-an-address" })), isCode("CONFIG_INVALID"));
  assert.throws(() => loadConfig(file("array.json", "[]")), isCode("CONFIG_INVALID"));
  assert.throws(() => loadConfig(file("bad.json", "{not json")), isCode("CONFIG_INVALID"));
});

test("on Aevum the Lacre address comes only from the committed network config", () => {
  // The committed config has no Lacre address until the Aevum deploy, so Aevum is refused for now,
  // and a config file can never supply its own Lacre address for Aevum.
  assert.throws(() => loadConfig(writeConfig({ network: "aevum", lacre: undefined })), isCode("NOT_DEPLOYED"));
  assert.throws(() => loadConfig(writeConfig({ network: "aevum" })), isCode("CONFIG_INVALID"));
});

test("a key file that is too open, or a config others can read, stops the server from starting", () => {
  const config = writeConfig();
  chmodSync(join(dir, "agent-evm.password"), 0o644);
  assert.throws(() => loadConfig(config), isCode("TOO_OPEN"));
  chmodSync(join(dir, "agent-evm.password"), 0o600);
  chmodSync(join(dir, "agent-evm.keystore"), 0o604);
  assert.throws(() => loadConfig(config), isCode("TOO_OPEN"));
  chmodSync(join(dir, "agent-evm.keystore"), 0o600);
  chmodSync(config, 0o666);
  assert.throws(() => loadConfig(config), isCode("TOO_OPEN"));
});

test("the server itself refuses to start when the EVM keystore or its password file is too open", () => {
  const index = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "index.ts");
  const config = writeConfig();
  for (const [name, role] of [["agent-evm.password", "EVM password file"], ["agent-evm.keystore", "EVM keystore"]] as const) {
    chmodSync(join(dir, name), 0o644);
    const run = spawnSync(process.execPath, [index, "--config", config], { encoding: "utf8", input: "" });
    assert.equal(run.status, 1, name);
    assert.equal(run.stdout, "", "nothing on the MCP channel");
    assert.match(run.stderr, new RegExp(`${role} must be readable only by its owner`));
    assert.ok(!run.stderr.includes(dir), "no path in the message");
    chmodSync(join(dir, name), 0o600);
  }
});
