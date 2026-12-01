// The wallet layer (additions A, B and E of docs/plans/step-6-web.md), against fake EIP-1193 providers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { WaitForTransactionReceiptTimeoutError } from "viem";
import { aevumFork, aevumTestnet, TUSD8_ADDRESS } from "@aevum-kit/aevum";
import { discoverWallets, walletName } from "../src/lib/wallet/eip6963.ts";
import {
  WalletError,
  connectWallet,
  sendLegacyTransaction,
  signTypedData,
  switchToChain,
} from "../src/lib/wallet/guarded.ts";
import { checkStartup } from "../src/lib/startup-check.ts";

const ACCOUNT = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const OTHER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const LACRE = "0x1111111111111111111111111111111111111111";
const UUID = "350670db-19fa-4704-a166-e52e178b59d2";

/** An EIP-1193 provider that answers like a wallet on `chainId` and records every request. */
function fakeProvider({ chainId = aevumTestnet.id, accounts = [ACCOUNT], overrides = {} } = {}) {
  const calls = [];
  const state = { chainId };
  const provider = {
    calls,
    state,
    async request({ method, params }) {
      calls.push({ method, params });
      if (method in overrides) return overrides[method](params, state);
      switch (method) {
        case "eth_chainId":
          return `0x${state.chainId.toString(16)}`;
        case "eth_accounts":
        case "eth_requestAccounts":
          return accounts;
        case "eth_gasPrice":
          return "0x3b9aca00";
        case "eth_estimateGas":
          return "0x5208";
        case "eth_getTransactionCount":
          return "0x0";
        case "eth_getBlockByNumber":
          return { baseFeePerGas: null, number: "0x1", timestamp: "0x1", transactions: [] };
        case "eth_sendTransaction":
          return `0x${"aa".repeat(32)}`;
        case "eth_signTypedData_v4":
          return `0x${"bb".repeat(65)}`;
        default:
          throw new Error(`unexpected ${method}`);
      }
    },
  };
  return provider;
}

const methods = (provider) => provider.calls.map((c) => c.method);
const TX_HASH = `0x${"aa".repeat(32)}`;
const okReceipt = { transactionHash: TX_HASH, from: ACCOUNT.toLowerCase(), to: LACRE, status: "success", blockNumber: 7n };

/** The app's own RPC (not the wallet's): answers receipts and records what it was asked. */
function fakeAppRpc(answer = () => okReceipt) {
  const asked = [];
  return {
    asked,
    async waitForTransactionReceipt(args) {
      asked.push(args);
      return answer(args);
    },
  };
}

const session = (provider, chain = aevumTestnet, rpc = fakeAppRpc()) => ({ provider, account: ACCOUNT, chain, rpc });
const typedData = {
  domain: { name: "tUSD8", version: "2", chainId: aevumTestnet.id, verifyingContract: TUSD8_ADDRESS },
  types: { Ping: [{ name: "value", type: "uint256" }] },
  primaryType: "Ping",
  message: { value: 1n },
};

async function rejectsWith(promise, code) {
  await assert.rejects(promise, (error) => error instanceof WalletError && error.code === code);
}

// ---------- E: EIP-6963 announcements are untrusted ----------

/** A window stand-in: an EventTarget that answers requestProvider with the given announcements. */
function fakeWindow(announcements, ethereum) {
  const target = new EventTarget();
  target.ethereum = ethereum;
  target.addEventListener("eip6963:requestProvider", () => {
    for (const detail of announcements) target.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
  });
  return target;
}

function discover(target) {
  let latest = [];
  const stop = discoverWallets(target, (wallets) => {
    latest = wallets;
  });
  stop();
  return latest;
}

const announcement = (info, provider = fakeProvider()) => ({
  info: { uuid: UUID, name: "Good Wallet", icon: "data:image/svg+xml,<svg onload=alert(1)>", rdns: "io.good.wallet", ...info },
  provider,
});

test("discovery keeps valid announcements and never exposes their icons", () => {
  const [wallet, ...rest] = discover(fakeWindow([announcement({})]));
  assert.equal(rest.length, 0);
  assert.deepEqual(Object.keys(wallet).sort(), ["id", "name", "provider", "rdns"]);
  assert.equal(wallet.name, "Good Wallet");
  assert.equal(wallet.rdns, "io.good.wallet");
  assert.ok(!JSON.stringify({ ...wallet, provider: undefined }).includes("svg"));
});

test("discovery drops malformed announcements", () => {
  const bad = [
    null,
    "wallet",
    { info: { uuid: UUID, name: "No provider" } },
    { info: { uuid: UUID, name: "Bad provider" }, provider: { request: "nope" } },
    announcement({ uuid: "not-a-uuid" }),
    announcement({ name: 42 }),
    announcement({ name: "‮​  " }),
    { info: null, provider: fakeProvider() },
  ];
  assert.deepEqual(discover(fakeWindow(bad)), []);
});

test("discovery survives an announcement whose getters throw", () => {
  const hostile = {
    get info() {
      throw new Error("boom");
    },
    provider: fakeProvider(),
  };
  assert.deepEqual(discover(fakeWindow([hostile, announcement({})])).map((w) => w.name), ["Good Wallet"]);
});

test("discovery keeps one entry per uuid and caps the list", () => {
  const many = Array.from({ length: 40 }, (_, i) =>
    announcement({ uuid: `350670db-19fa-4704-a166-${String(i).padStart(12, "0")}`, name: `W${i}` }),
  );
  assert.equal(discover(fakeWindow([announcement({}), announcement({ name: "Copy" })])).length, 1);
  assert.equal(discover(fakeWindow(many)).length, 16);
});

test("an invalid rdns is dropped, not shown", () => {
  const [wallet] = discover(fakeWindow([announcement({ rdns: "<b>evil</b>" })]));
  assert.equal(wallet.rdns, "");
});

test("window.ethereum is the fallback, under a generic name, only if no announcement has it", () => {
  const injected = fakeProvider();
  assert.deepEqual(discover(fakeWindow([], injected)).map((w) => [w.id, w.name]), [["injected", "Browser wallet"]]);
  assert.equal(discover(fakeWindow([announcement({}, injected)], injected)).length, 1);
  assert.deepEqual(discover(fakeWindow([], { request: "nope" })), []);
  assert.deepEqual(discover(fakeWindow([])), []);
});

test("walletName strips control, format and bidi characters and caps the length", () => {
  assert.equal(walletName("  Meta‮ksaM​  Wallet\n"), "MetaksaM Wallet");
  assert.equal(walletName("x".repeat(100)), "x".repeat(40));
  assert.equal(walletName("🦊".repeat(50)), "🦊".repeat(40), "the cap counts code points");
  assert.equal(walletName("\u0000‮"), undefined);
  assert.equal(walletName(7), undefined);
});

// ---------- A: chain and account check before every signature and transaction ----------

test("connectWallet returns the first account, checksummed", async () => {
  const provider = fakeProvider({ accounts: [ACCOUNT.toLowerCase(), OTHER] });
  assert.equal(await connectWallet(provider), ACCOUNT);
  await rejectsWith(connectWallet(fakeProvider({ accounts: [] })), "NO_ACCOUNT");
  await rejectsWith(connectWallet(fakeProvider({ accounts: ["0x1234"] })), "NO_ACCOUNT");
  await rejectsWith(connectWallet(fakeProvider({ overrides: { eth_requestAccounts: () => "nope" } })), "NO_ACCOUNT");
});

test("signs typed data only on the app's chain", async () => {
  const right = fakeProvider();
  assert.equal(await signTypedData(session(right), typedData), `0x${"bb".repeat(65)}`);
  assert.deepEqual(methods(right).slice(0, 2), ["eth_chainId", "eth_accounts"]);
  assert.ok(methods(right).includes("eth_signTypedData_v4"));

  const wrong = fakeProvider({ chainId: aevumFork.id });
  await rejectsWith(signTypedData(session(wrong), typedData), "WRONG_CHAIN");
  assert.ok(!methods(wrong).includes("eth_signTypedData_v4"), "nothing was sent to sign");
});

test("WRONG_CHAIN says which chain the wallet is on and which one the app needs", async () => {
  await assert.rejects(signTypedData(session(fakeProvider({ chainId: 1 })), typedData), (error) => {
    assert.equal(error.code, "WRONG_CHAIN");
    assert.equal(error.expectedChainId, aevumTestnet.id);
    assert.equal(error.actualChainId, 1);
    return true;
  });
});

test("refuses typed data whose domain names another chain", async () => {
  const provider = fakeProvider();
  const forked = { ...typedData, domain: { ...typedData.domain, chainId: aevumFork.id } };
  await rejectsWith(signTypedData(session(provider), forked), "WRONG_CHAIN");
  assert.ok(!methods(provider).includes("eth_signTypedData_v4"));
});

test("refuses when the wallet no longer exposes the connected account", async () => {
  const provider = fakeProvider({ accounts: [OTHER] });
  await rejectsWith(signTypedData(session(provider), typedData), "ACCOUNT_CHANGED");
  await rejectsWith(sendLegacyTransaction(session(provider), { to: LACRE, data: "0x" }), "ACCOUNT_CHANGED");
  assert.ok(!methods(provider).some((m) => m === "eth_signTypedData_v4" || m === "eth_sendTransaction"));
});

test("refuses a malformed eth_chainId answer", async () => {
  for (const answer of ["44005", "0x", "0xzz", 44005, null]) {
    const provider = fakeProvider({ overrides: { eth_chainId: () => answer } });
    await rejectsWith(signTypedData(session(provider), typedData), "BAD_RESPONSE");
  }
});

test("sends legacy (type 0) transactions with an explicit chainId and gasPrice, only on the app's chain", async () => {
  const right = fakeProvider();
  await sendLegacyTransaction(session(right), { to: LACRE, data: "0x1234" });
  const sent = right.calls.find((c) => c.method === "eth_sendTransaction").params;
  assert.deepEqual(sent, [
    { from: ACCOUNT, to: LACRE, data: "0x1234", gasPrice: "0x3b9aca00", chainId: "0xabe5", type: "0x0" },
  ]);

  const withValue = fakeProvider();
  await sendLegacyTransaction(session(withValue), { to: LACRE, data: "0x", value: 255n });
  assert.equal(withValue.calls.find((c) => c.method === "eth_sendTransaction").params[0].value, "0xff");

  const wrong = fakeProvider({ chainId: 1 });
  await rejectsWith(sendLegacyTransaction(session(wrong), { to: LACRE, data: "0x" }), "WRONG_CHAIN");
  assert.ok(!methods(wrong).includes("eth_sendTransaction"));
});

test("refuses a malformed eth_gasPrice answer", async () => {
  const provider = fakeProvider({ overrides: { eth_gasPrice: () => 12 } });
  await rejectsWith(sendLegacyTransaction(session(provider), { to: LACRE, data: "0x" }), "BAD_RESPONSE");
  assert.ok(!methods(provider).includes("eth_sendTransaction"));
});

test("waits for the receipt on the app's RPC, not the wallet's, and returns it", async () => {
  const provider = fakeProvider();
  const rpc = fakeAppRpc();
  const submitted = [];
  const receipt = await sendLegacyTransaction(session(provider, aevumTestnet, rpc), { to: LACRE, data: "0x" }, {
    onSubmitted: (hash) => submitted.push(hash),
  });
  assert.equal(receipt, okReceipt);
  assert.deepEqual(submitted, [TX_HASH]);
  assert.equal(rpc.asked.length, 1);
  assert.equal(rpc.asked[0].hash, TX_HASH);
  assert.ok(rpc.asked[0].timeout > 0);
  assert.ok(!methods(provider).includes("eth_getTransactionReceipt"), "the wallet is not asked for the receipt");
});

test("refuses a malformed transaction hash from the wallet before asking the RPC", async () => {
  const provider = fakeProvider({ overrides: { eth_sendTransaction: () => "0x1234" } });
  const rpc = fakeAppRpc();
  await rejectsWith(sendLegacyTransaction(session(provider, aevumTestnet, rpc), { to: LACRE, data: "0x" }), "BAD_RESPONSE");
  assert.equal(rpc.asked.length, 0);
});

test("NOT_LANDED when the app's RPC never sees the transaction", async () => {
  const rpc = fakeAppRpc(({ hash }) => {
    throw new WaitForTransactionReceiptTimeoutError({ hash });
  });
  await assert.rejects(sendLegacyTransaction(session(fakeProvider(), aevumTestnet, rpc), { to: LACRE, data: "0x" }), (error) => {
    assert.equal(error.code, "NOT_LANDED");
    assert.match(error.message, /did not land on QDay Aevum Testnet/);
    assert.equal(error.transactionHash, TX_HASH);
    return true;
  });
});

test("RPC_UNREACHABLE when the app's RPC fails while waiting", async () => {
  const rpc = fakeAppRpc(() => {
    throw new Error("fetch failed");
  });
  await rejectsWith(sendLegacyTransaction(session(fakeProvider(), aevumTestnet, rpc), { to: LACRE, data: "0x" }), "RPC_UNREACHABLE");
});

test("REVERTED when the transaction landed but failed", async () => {
  const rpc = fakeAppRpc(() => ({ ...okReceipt, status: "reverted" }));
  await rejectsWith(sendLegacyTransaction(session(fakeProvider(), aevumTestnet, rpc), { to: LACRE, data: "0x" }), "REVERTED");
});

test("refuses a receipt that does not match what was sent", async () => {
  const other = "0x4444444444444444444444444444444444444444";
  for (const bad of [
    { ...okReceipt, transactionHash: `0x${"cc".repeat(32)}` },
    { ...okReceipt, from: other },
    { ...okReceipt, to: other },
    { ...okReceipt, to: null },
  ]) {
    const rpc = fakeAppRpc(() => bad);
    await rejectsWith(sendLegacyTransaction(session(fakeProvider(), aevumTestnet, rpc), { to: LACRE, data: "0x" }), "BAD_RESPONSE");
  }
});

test("switchToChain asks the wallet to switch, then checks the result", async () => {
  const provider = fakeProvider({
    chainId: 1,
    overrides: {
      wallet_switchEthereumChain: ([{ chainId }], state) => {
        state.chainId = Number.parseInt(chainId, 16);
        return null;
      },
    },
  });
  await switchToChain(provider, aevumTestnet);
  assert.deepEqual(provider.calls.find((c) => c.method === "wallet_switchEthereumChain").params, [{ chainId: "0xabe5" }]);
  assert.equal(provider.state.chainId, aevumTestnet.id);
});

test("switchToChain adds the chain when the wallet does not know it (4902)", async () => {
  const provider = fakeProvider({
    chainId: 1,
    overrides: {
      wallet_switchEthereumChain: () => {
        throw Object.assign(new Error("Unrecognized chain"), { code: 4902 });
      },
      wallet_addEthereumChain: ([params], state) => {
        state.chainId = Number.parseInt(params.chainId, 16);
        return null;
      },
    },
  });
  await switchToChain(provider, aevumTestnet);
  const [added] = provider.calls.find((c) => c.method === "wallet_addEthereumChain").params;
  assert.deepEqual(added, {
    chainId: "0xabe5",
    chainName: aevumTestnet.name,
    nativeCurrency: aevumTestnet.nativeCurrency,
    rpcUrls: ["https://rpc-test.qday.info"],
    blockExplorerUrls: ["https://explorer-test.qday.info"],
  });
});

test("switchToChain fails if the wallet ends up on another chain", async () => {
  const provider = fakeProvider({ chainId: 1, overrides: { wallet_switchEthereumChain: () => null } });
  await rejectsWith(switchToChain(provider, aevumTestnet), "WRONG_CHAIN");
});

test("switchToChain passes other wallet errors on (for example, the user said no)", async () => {
  const rejected = Object.assign(new Error("User rejected the request."), { code: 4001 });
  const provider = fakeProvider({
    chainId: 1,
    overrides: {
      wallet_switchEthereumChain: () => {
        throw rejected;
      },
    },
  });
  await assert.rejects(switchToChain(provider, aevumTestnet), (error) => error === rejected);
  assert.ok(!methods(provider).includes("wallet_addEthereumChain"));
});

// ---------- B: startup check of the RPC's chain and the contracts' code ----------

const CODE = "0x6080";

function fakeRpc({ chainId = aevumTestnet.id, code = { [LACRE]: CODE, [TUSD8_ADDRESS]: CODE }, fail = false, token = TUSD8_ADDRESS } = {}) {
  return {
    async readContract({ address, functionName }) {
      assert.equal(address, LACRE);
      assert.equal(functionName, "token");
      return token;
    },
    async getChainId() {
      if (fail) throw new Error("fetch failed");
      return chainId;
    },
    async getCode({ address }) {
      return code[address];
    },
  };
}

const expected = { chain: aevumTestnet, lacre: LACRE, token: TUSD8_ADDRESS };

test("startup check passes when the chain id and both contracts are right", async () => {
  assert.deepEqual(await checkStartup(fakeRpc(), expected), { ok: true, problems: [] });
});

test("startup check fails on a wrong chain id and does not trust that chain's code", async () => {
  const result = await checkStartup(fakeRpc({ chainId: 1 }), expected);
  assert.equal(result.ok, false);
  assert.deepEqual(result.problems, [`The network answered as chain 1, but this app is built for ${aevumTestnet.name} (chain 44005).`]);
});

test("startup check fails without contract code at Lacre or tUSD8", async () => {
  for (const code of [{ [TUSD8_ADDRESS]: CODE }, { [LACRE]: "0x", [TUSD8_ADDRESS]: CODE }]) {
    const result = await checkStartup(fakeRpc({ code }), expected);
    assert.equal(result.ok, false);
    assert.match(result.problems.join(" "), /No Lacre contract/);
  }
  const noToken = await checkStartup(fakeRpc({ code: { [LACRE]: CODE } }), expected);
  assert.equal(noToken.ok, false);
  assert.match(noToken.problems.join(" "), /No tUSD8 contract/);
});

test("startup check fails when Lacre's address is not configured", async () => {
  const result = await checkStartup(fakeRpc(), { ...expected, lacre: undefined });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /address is not configured/);
});

test("startup check fails when the RPC cannot be reached", async () => {
  const result = await checkStartup(fakeRpc({ fail: true }), expected);
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /Could not reach/);
});

test("startup check fails when Lacre's token is not the configured tUSD8", async () => {
  const result = await checkStartup(fakeRpc({ token: "0x4444444444444444444444444444444444444444" }), expected);
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /uses a different token/);
});
