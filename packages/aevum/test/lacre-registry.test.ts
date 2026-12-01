import assert from "node:assert/strict";
import { test } from "node:test";
import { keccak256, stringToHex, type Address, type Hex, type PublicClient } from "viem";
import { LACRE_KEY_KIND, readLacreKey } from "../src/lacre-registry.ts";

const LACRE: Address = "0x1111111111111111111111111111111111111111";
const ACCOUNT: Address = "0x2222222222222222222222222222222222222222";
const OTHER: Address = "0x3333333333333333333333333333333333333333";
const SERIALIZED = "pqcv1.x-wing.public.AAAA";
const PUBLIC_KEY: Hex = stringToHex(SERIALIZED);
const KEY_HASH = keccak256(PUBLIC_KEY);
const BLOCK = 50n;
const kind = LACRE_KEY_KIND.encryption;

const goodLog = {
  address: LACRE,
  blockNumber: BLOCK,
  args: { account: ACCOUNT, kind, version: 2, keyHash: KEY_HASH, publicKey: PUBLIC_KEY },
};

interface Options {
  active?: number;
  revoked?: boolean;
  storedHash?: Hex;
  logs?: readonly unknown[];
}

function fakeClient({ active = 2, revoked = false, storedHash = KEY_HASH, logs = [goodLog] }: Options = {}) {
  const queries: Record<string, unknown>[] = [];
  const client = {
    readContract: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
      assert.equal(args[0], ACCOUNT);
      if (functionName === "activeKey") return [active, revoked];
      if (functionName === "keyVersion") return { keyHash: storedHash, blockNumber: BLOCK, revoked };
      throw new Error(functionName);
    },
    getContractEvents: async (query: Record<string, unknown>) => {
      queries.push(query);
      return logs;
    },
  } as unknown as PublicClient;
  return { client, queries };
}

const withArgs = (args: Record<string, unknown>) => ({ ...goodLog, args: { ...goodLog.args, ...args } });

test("reads the active version, then its KeyPublished event at the stored block, filtered by account, kind and version", async () => {
  const { client, queries } = fakeClient();
  const record = await readLacreKey(client, LACRE, ACCOUNT, kind);
  assert.deepEqual(record, { account: ACCOUNT, version: 2, serialized: SERIALIZED, keyHash: KEY_HASH, revoked: false });
  const { abi: _abi, ...query } = queries[0] ?? {};
  assert.deepEqual(query, {
    address: LACRE,
    eventName: "KeyPublished",
    args: { account: ACCOUNT, kind, version: 2 },
    fromBlock: BLOCK,
    toBlock: BLOCK,
  });
});

test("reports the revoked flag from storage", async () => {
  const { client } = fakeClient({ revoked: true });
  assert.equal((await readLacreKey(client, LACRE, ACCOUNT, kind)).revoked, true);
});

test("refuses an account with no key, or a version that doesn't exist", async () => {
  await assert.rejects(readLacreKey(fakeClient({ active: 0 }).client, LACRE, ACCOUNT, kind), /no key version/);
  await assert.rejects(readLacreKey(fakeClient().client, LACRE, ACCOUNT, kind, 3), /no key version/);
});

test("refuses an event that does not match registry storage (the RPC is not trusted)", async () => {
  const cases: [string, readonly unknown[]][] = [
    ["no event", []],
    ["two events", [goodLog, goodLog]],
    ["another contract", [{ ...goodLog, address: OTHER }]],
    ["another block", [{ ...goodLog, blockNumber: BLOCK + 1n }]],
    ["another account", [withArgs({ account: OTHER })]],
    ["another kind", [withArgs({ kind: LACRE_KEY_KIND.signing })]],
    ["another version", [withArgs({ version: 1 })]],
    ["another key hash", [withArgs({ keyHash: `0x${"00".repeat(32)}` })]],
    ["a public key that doesn't hash to the stored hash", [withArgs({ publicKey: stringToHex(`${SERIALIZED}B`) })]],
    ["no public key", [withArgs({ publicKey: undefined })]],
  ];
  for (const [label, logs] of cases) {
    await assert.rejects(readLacreKey(fakeClient({ logs }).client, LACRE, ACCOUNT, kind), /KeyPublished/, label);
  }
});
