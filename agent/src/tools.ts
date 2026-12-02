// The MCP surface of lacre-mcp: exactly one tool. Structure after packages/mcp-server/src/tools.ts in the
// user's pqc-sdk repo (tool definitions apart from handlers and the keystore), with credit.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { PAY_RESULT_KEYS, type PayResult } from "./handlers.ts";

export const TOOL_NAME = "lacre_pay_invoice";
export const SERVER_NAME = "lacre-mcp";
export const SERVER_VERSION = "0.1.0";

const ID = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;

const inputSchema = z
  .object({ invoiceId: z.string().regex(ID).describe("The Lacre invoice id: 0x followed by 64 hexadecimal characters.") })
  .strict();

const outputSchema = z
  .object({
    outcome: z.enum(["paid", "refused"]),
    invoiceId: z.string().regex(ID).nullable(),
    merchant: z.string().regex(ADDRESS).nullable(),
    amount: z.object({ units: z.string().regex(/^\d+$/), tusd8: z.string().regex(/^\d+(\.\d+)?$/) }).strict().nullable(),
    dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
    reason: z.string().regex(/^[A-Z_]+$/).nullable(),
    transactionHash: z.string().regex(HASH).nullable(),
    explorerUrl: z.string().url().nullable(),
  })
  .strict();

const DESCRIPTION = [
  "Pays one Lacre invoice in tUSD8 from this agent's own wallet, if and only if every check passes:",
  "the invoice is addressed to this agent, its merchant signature verifies, and it fits the on-chain",
  "mandate set by the agent's owner (allowed merchant, per-invoice cap, daily cap, expiry, not revoked).",
  "The only input is the invoice id; the amount and merchant always come from the contract.",
  "Returns the outcome, the merchant, the amount, the due date and, if paid, the transaction hash;",
  "otherwise a fixed refusal reason. It never returns the invoice's text.",
].join(" ");

/** One line, built only from the result's fields. */
export function summarize(result: PayResult): string {
  const invoice = result.invoiceId ? ` invoice ${result.invoiceId}` : "";
  if (result.outcome === "paid") {
    return `Paid${invoice}: ${result.amount?.tusd8} tUSD8 to merchant ${result.merchant}, due ${result.dueDate}. Transaction ${result.transactionHash}.`;
  }
  const tail = result.transactionHash
    ? `A transaction was sent (${result.transactionHash}); check it before trying again.`
    : result.reason === "NOT_CONFIRMED"
      ? "A transaction may have been sent; check the agent's account on the explorer before trying again."
      : "No payment was confirmed.";
  return `Refused${invoice}: ${result.reason}. ${tail}`;
}

/** Only the agreed fields, in a fixed order, whatever the handler returned. */
function pick(result: PayResult): Record<string, unknown> {
  return Object.fromEntries(PAY_RESULT_KEYS.map((key) => [key, result[key]]));
}

export function createServer(pay: (input: unknown) => Promise<PayResult>): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
  server.registerTool(
    TOOL_NAME,
    {
      title: "Pay a Lacre invoice",
      description: DESCRIPTION,
      inputSchema,
      outputSchema,
      // It moves funds: destructive, so clients keep asking a human (security review L5).
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    async (args) => {
      const result = await pay({ invoiceId: args.invoiceId });
      return { content: [{ type: "text", text: summarize(result) }], structuredContent: pick(result), isError: false };
    },
  );
  return server;
}
