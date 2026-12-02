// Task 5: agent/scripts/setup.sh creates the agent's files in ~/.lacre (here a temporary HOME) and prints
// the next steps. It needs cast and openssl, but no chain: it never sends a transaction.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { withXwingSecret } from "../src/files.ts";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "setup.sh");
const LACRE = "0x1111111111111111111111111111111111111111";
let home: string;

const run = (...args: string[]) =>
  spawnSync("sh", [SCRIPT, ...args], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: home } });

before(() => {
  home = mkdtempSync(join(tmpdir(), "lacre-home-"));
  chmodSync(home, 0o700);
});
after(() => rmSync(home, { recursive: true, force: true }));

test("setup creates the keystore, password, X-Wing key and config with private permissions", async () => {
  const result = run("--network", "fork", "--lacre", LACRE);
  assert.equal(result.status, 0, result.stderr);
  const dir = join(home, ".lacre");
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  for (const name of ["agent-evm.keystore", "agent-evm.password", "agent-xwing.key", "agent.json"]) {
    assert.equal(statSync(join(dir, name)).mode & 0o777, 0o600, name);
  }
  const config = loadConfig(join(dir, "agent.json"));
  assert.equal(config.network, "fork");
  assert.equal(config.lacre, LACRE);
  await withXwingSecret(config.xwingSecretKeyFile, async (key) => assert.equal(key.bytes.length, 32));

  // The output names the agent and the next steps, and never the password or a secret key.
  const password = readFileSync(join(dir, "agent-evm.password"), "utf8").trim();
  assert.ok(!result.stdout.includes(password) && !result.stderr.includes(password));
  assert.match(result.stdout, new RegExp(`Agent address: ${config.account}`));
  assert.match(result.stdout, /publishKey\(uint8,bytes\)" 0 0x[0-9a-f]+/);
  assert.match(result.stdout, /acceptOwner\(address\)" <OWNER_ADDRESS>/);
  assert.match(result.stdout, /--keystore .*agent-evm\.keystore --password-file .*agent-evm\.password/);
});

test("setup never overwrites an existing agent", () => {
  const before = readFileSync(join(home, ".lacre", "agent.json"), "utf8");
  const again = run("--network", "fork", "--lacre", LACRE);
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /already exists/);
  assert.equal(readFileSync(join(home, ".lacre", "agent.json"), "utf8"), before);
});

test("setup refuses bad arguments, and Aevum until Lacre is deployed there", () => {
  const first = home;
  const other = mkdtempSync(join(tmpdir(), "lacre-home-"));
  try {
    home = other;
    assert.notEqual(run("--network", "mainnet").status, 0);
    assert.notEqual(run("--network", "fork").status, 0, "fork needs --lacre");
    assert.notEqual(run("--network", "fork", "--lacre", "0xnope").status, 0);
    const aevum = run("--network", "aevum");
    assert.notEqual(aevum.status, 0);
    assert.match(aevum.stderr, /not deployed/);
    assert.throws(() => statSync(join(other, ".lacre", "agent-evm.keystore")), "nothing created on a refusal");
  } finally {
    home = first;
    rmSync(other, { recursive: true, force: true });
  }
});
