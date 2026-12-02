// The server as Claude Desktop runs it: a child process over stdio, with the SDK's default environment,
// on `make fork`. One valid invoice is paid and one addressed to someone else is refused.
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { MERCHANT, OTHER_PAYER, OWNER, bindAgent, chainNow, createInvoice, send, setupFork, tusd8Balance, type Fixture } from "./fork-fixture.ts";

const T = 1_000_000n;
const INDEX = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "index.ts");
let fx: Fixture;
let client: Client;
let stderr = "";

before(async () => {
  fx = await setupFork();
  await bindAgent(fx);
  await send(OWNER, "setMandate", [fx.agent, 5n * T, 8n * T, (await chainNow()) + 86_400n]);
  await send(OWNER, "setMerchantAllowed", [fx.agent, MERCHANT, true]);
  const transport = new StdioClientTransport({ command: process.execPath, args: [INDEX, "--config", fx.configPath], stderr: "pipe" });
  transport.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  client = new Client({ name: "stdio-test", version: "0.0.0" });
  await client.connect(transport);
});
after(async () => {
  await client?.close();
  fx?.cleanup();
});

test("over stdio: lists one tool, pays a valid invoice, refuses one addressed to someone else", async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), ["lacre_pay_invoice"]);

  const merchantBefore = await tusd8Balance(MERCHANT);
  const id = await createInvoice(fx, { amount: 2n * T });
  const paid = await client.callTool({ name: "lacre_pay_invoice", arguments: { invoiceId: id } });
  assert.equal((paid.structuredContent as { outcome: string }).outcome, "paid", JSON.stringify(paid.structuredContent));
  assert.equal(await tusd8Balance(MERCHANT), merchantBefore + 2n * T);

  const other = await createInvoice(fx, { payer: OTHER_PAYER, amount: 1n * T });
  const refused = await client.callTool({ name: "lacre_pay_invoice", arguments: { invoiceId: other } });
  assert.deepEqual(
    [(refused.structuredContent as { outcome: string }).outcome, (refused.structuredContent as { reason: string }).reason],
    ["refused", "NOT_ADDRESSED_TO_AGENT"],
  );
  assert.equal(await tusd8Balance(MERCHANT), merchantBefore + 2n * T);
});

test("the server's stderr names no path or secret", () => {
  assert.match(stderr, /lacre-mcp: ready on fork/);
  for (const forbidden of [fx.dir, "password", "keystore", ".key"]) assert.ok(!stderr.includes(forbidden), forbidden);
});
