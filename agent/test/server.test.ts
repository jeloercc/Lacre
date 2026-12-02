// Task 4 (MCP layer): the server exposes exactly one tool, lacre_pay_invoice, whose only input is the
// invoice id, and whose result is exactly the agreed fields (decision C, docs/plans/step-7-agent.md).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { PAY_RESULT_KEYS, type PayResult } from "../src/handlers.ts";
import { TOOL_NAME, createServer, summarize } from "../src/tools.ts";

const ID = `0x${"ab".repeat(32)}` as const;
const PAID: PayResult = {
  outcome: "paid",
  invoiceId: ID,
  merchant: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  amount: { units: "2000000", tusd8: "2" },
  dueDate: "2026-12-31",
  reason: null,
  transactionHash: `0x${"cd".repeat(32)}`,
  explorerUrl: `https://explorer-test.qday.info/tx/0x${"cd".repeat(32)}`,
};
const REFUSED: PayResult = { ...PAID, outcome: "refused", reason: "OVER_DAILY_CAP", dueDate: "2026-12-31", transactionHash: null, explorerUrl: null };

async function connect(handler: (input: unknown) => Promise<PayResult>) {
  const server = createServer(handler);
  const client = new Client({ name: "test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

test("the server lists exactly one tool, whose only input is the invoice id", async () => {
  const client = await connect(async () => PAID);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), [TOOL_NAME]);
  const [tool] = tools;
  assert.equal(TOOL_NAME, "lacre_pay_invoice");
  assert.deepEqual(Object.keys(tool!.inputSchema.properties ?? {}), ["invoiceId"]);
  assert.deepEqual(tool!.inputSchema.required, ["invoiceId"]);
  assert.deepEqual(Object.keys(tool!.outputSchema?.properties ?? {}).sort(), [...PAY_RESULT_KEYS].sort());
  assert.equal(tool!.annotations?.readOnlyHint, false);
  assert.equal(tool!.annotations?.destructiveHint, true, "it moves funds");
  assert.equal(tool!.annotations?.idempotentHint, undefined);
  assert.equal(tool!.annotations?.openWorldHint, true);
});

test("a call returns exactly the agreed fields, and a one-line summary built only from them", async () => {
  const seen: unknown[] = [];
  const client = await connect(async (input) => {
    seen.push(input);
    return PAID;
  });
  const result = await client.callTool({ name: TOOL_NAME, arguments: { invoiceId: ID } });
  assert.deepEqual(seen, [{ invoiceId: ID }]);
  assert.deepEqual(result.structuredContent, PAID);
  assert.equal(result.isError, false);
  assert.deepEqual(result.content, [{ type: "text", text: summarize(PAID) }]);
});

test("summaries say what happened, from the fields only", () => {
  assert.equal(
    summarize(PAID),
    `Paid invoice ${ID}: 2 tUSD8 to merchant ${PAID.merchant}, due 2026-12-31. Transaction ${PAID.transactionHash}.`,
  );
  assert.equal(summarize(REFUSED), `Refused invoice ${ID}: OVER_DAILY_CAP. No payment was confirmed.`);
  assert.equal(
    summarize({ ...REFUSED, invoiceId: null, merchant: null, amount: null, dueDate: null, reason: "INVALID_ID" }),
    "Refused: INVALID_ID. No payment was confirmed.",
  );
  assert.equal(
    summarize({ ...REFUSED, reason: "NOT_CONFIRMED" }),
    `Refused invoice ${ID}: NOT_CONFIRMED. A transaction may have been sent; check the agent's account on the explorer before trying again.`,
  );
  assert.equal(
    summarize({ ...REFUSED, reason: "NOT_CONFIRMED", transactionHash: PAID.transactionHash }),
    `Refused invoice ${ID}: NOT_CONFIRMED. A transaction was sent (${PAID.transactionHash}); check it before trying again.`,
  );
});

test("malformed input never reaches the handler", async () => {
  let calls = 0;
  const client = await connect(async () => {
    calls += 1;
    return PAID;
  });
  for (const args of [{}, { invoiceId: "0x12" }, { invoiceId: ID, amount: "1" }, { invoiceId: 5 }]) {
    const result = await client.callTool({ name: TOOL_NAME, arguments: args as Record<string, unknown> });
    assert.equal(result.isError, true, JSON.stringify(args));
  }
  assert.equal(calls, 0);
});

test("the server refuses to start on a bad config, and writes nothing to stdout (the MCP channel)", () => {
  const index = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "index.ts");
  const run = spawnSync(process.execPath, [index, "--config", "/nonexistent/agent.json"], { encoding: "utf8", input: "" });
  assert.equal(run.status, 1);
  assert.equal(run.stdout, "");
  assert.match(run.stderr, /agent config does not exist/);
  const bad = spawnSync(process.execPath, [index, "--unknown"], { encoding: "utf8", input: "" });
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, "");
});
