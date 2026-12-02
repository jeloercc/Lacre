// Task 5: agent/scripts/setup.sh creates the agent's files in ~/.lacre (here a temporary HOME) and prints
// the next steps. It needs cast and openssl, but no chain: it never sends a transaction.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { withXwingSecret } from "../src/files.ts";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "setup.sh");
const LACRE = "0x1111111111111111111111111111111111111111";
const OWNER = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
let home: string;

const run = (...args: string[]) =>
  spawnSync("sh", [SCRIPT, ...args], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: home } });

before(() => {
  home = mkdtempSync(join(tmpdir(), "lacre-home-"));
  chmodSync(home, 0o700);
});
after(() => rmSync(home, { recursive: true, force: true }));

test("setup creates the keystore, password, X-Wing key and config with private permissions", async () => {
  const result = run("--network", "fork", "--owner", OWNER, "--lacre", LACRE);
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
  assert.match(result.stdout, new RegExp(`acceptOwner\\(address\\)" ${OWNER} `));
  assert.match(result.stdout, /--keystore '[^']*agent-evm\.keystore' --password-file '[^']*agent-evm\.password'/);
});

test("setup never overwrites an existing agent", () => {
  const before = readFileSync(join(home, ".lacre", "agent.json"), "utf8");
  const again = run("--network", "fork", "--owner", OWNER, "--lacre", LACRE);
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /already exists/);
  assert.equal(readFileSync(join(home, ".lacre", "agent.json"), "utf8"), before);
});

test("setup refuses bad arguments, and Aevum until Lacre is deployed there", () => {
  const first = home;
  const other = mkdtempSync(join(tmpdir(), "lacre-home-"));
  try {
    home = other;
    assert.notEqual(run("--network", "mainnet", "--owner", OWNER).status, 0);
    assert.notEqual(run("--network", "fork", "--lacre", LACRE).status, 0, "--owner is required");
    assert.notEqual(run("--network", "fork", "--owner", OWNER.toLowerCase(), "--lacre", LACRE).status, 0, "checksummed owner");
    assert.notEqual(run("--network", "fork", "--owner", OWNER).status, 0, "fork needs --lacre");
    assert.notEqual(run("--network", "fork", "--owner", OWNER, "--lacre", "0xnope").status, 0);
    const aevum = run("--network", "aevum", "--owner", OWNER);
    assert.notEqual(aevum.status, 0);
    assert.match(aevum.stderr, /not deployed/);
    assert.throws(() => statSync(join(other, ".lacre", "agent-evm.keystore")), "nothing created on a refusal");
  } finally {
    home = first;
    rmSync(other, { recursive: true, force: true });
  }
});

test("setup refuses a ~/.lacre that is a link, and removes what it created when a step fails", () => {
  const first = home;
  const other = mkdtempSync(join(tmpdir(), "lacre-home-"));
  try {
    home = other;
    const target = join(other, "elsewhere");
    mkdirSync(target, { mode: 0o700 });
    symlinkSync(target, join(other, ".lacre"));
    const linked = run("--network", "fork", "--owner", OWNER, "--lacre", LACRE);
    assert.notEqual(linked.status, 0);
    assert.match(linked.stderr, /must be a real folder/);
    assert.deepEqual(readdirSync(target), []);
    rmSync(join(other, ".lacre"));

    // A cast that fails at `wallet new`: the password file written before it must not stay behind.
    const bin = join(other, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "cast"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const failed = spawnSync("sh", [SCRIPT, "--network", "fork", "--owner", OWNER, "--lacre", LACRE], {
      encoding: "utf8",
      env: { PATH: `${bin}:${process.env.PATH ?? ""}`, HOME: other },
    });
    assert.notEqual(failed.status, 0);
    assert.ok(!existsSync(join(other, ".lacre", "agent-evm.password")), "no orphan password file");
  } finally {
    home = first;
    rmSync(other, { recursive: true, force: true });
  }
});
