// Receipts (task 9): the account's invoices, sent and received, from InvoiceCreated events scanned on our
// RPC, with each invoice's current status read from storage. Events whose fields don't match storage are
// left out. Nothing is decrypted here: an invoice is opened only when the user opens it (on /pay).
import { isAddressEqual, type Address, type Hex, type PublicClient } from "viem";
import { lacreAbi } from "@aevum-kit/aevum";
import { scanLacreEvents, type LacreLog } from "./scan.ts";

export interface ReceiptRow {
  readonly invoiceId: Hex;
  /** "merchant": you sent it. "payer": it was sent to you. */
  readonly role: "merchant" | "payer";
  readonly counterparty: Address;
  readonly amount: bigint;
  readonly blockNumber: bigint;
  readonly signingKeyVersion: number;
  readonly payerKeyVersion: number;
  /** 1 open, 2 paid, 3 cancelled (from storage, now). */
  readonly status: number;
}

export interface LoadReceiptsOptions {
  readonly client: Pick<PublicClient, "getContractEvents" | "getBlockNumber" | "readContract">;
  readonly lacre: Address;
  readonly account: Address;
  readonly deployBlock: bigint | undefined;
  readonly signal?: AbortSignal;
  readonly onProgress?: (done: bigint, total: bigint) => void;
}

export async function loadReceipts(options: LoadReceiptsOptions): Promise<{ rows: readonly ReceiptRow[]; complete: boolean }> {
  const { client, lacre, account, deployBlock, signal, onProgress } = options;
  const toBlock = await client.getBlockNumber();
  const scan = (args: Record<string, unknown>, offset: (done: bigint) => bigint) =>
    scanLacreEvents({
      client,
      lacre,
      eventName: "InvoiceCreated",
      args,
      fromBlock: deployBlock,
      toBlock,
      signal,
      onProgress: (done, total) => onProgress?.(offset(done), total * 2n),
    });
  const sent = await scan({ merchant: account }, (done) => done);
  const span = deployBlock !== undefined && toBlock >= deployBlock ? toBlock - deployBlock + 1n : 0n;
  const received = sent.complete ? await scan({ payer: account }, (done) => span + done) : { logs: [], complete: false };

  const rows: ReceiptRow[] = [];
  const seen = new Set<string>();
  for (const log of [...sent.logs, ...received.logs]) {
    const row = await toRow(client, lacre, account, log);
    if (row && !seen.has(row.invoiceId)) {
      seen.add(row.invoiceId);
      rows.push(row);
    }
  }
  rows.sort((a, b) => (a.blockNumber === b.blockNumber ? 0 : a.blockNumber > b.blockNumber ? -1 : 1));
  return { rows, complete: sent.complete && received.complete };
}

/** One receipt row, or undefined when the event and storage disagree (the RPC is not trusted). */
async function toRow(client: LoadReceiptsOptions["client"], lacre: Address, account: Address, log: LacreLog): Promise<ReceiptRow | undefined> {
  const args = log.args as { id: Hex; merchant: Address; payer: Address; amount: bigint; signingKeyVersion: number; payerKeyVersion: number };
  const stored = await client.readContract({ address: lacre, abi: lacreAbi, functionName: "invoiceOf", args: [args.id] });
  const matches =
    stored.status !== 0 &&
    isAddressEqual(stored.merchant, args.merchant) &&
    isAddressEqual(stored.payer, args.payer) &&
    stored.amount === args.amount &&
    stored.signingKeyVersion === args.signingKeyVersion;
  const role = isAddressEqual(args.merchant, account) ? "merchant" : isAddressEqual(args.payer, account) ? "payer" : undefined;
  if (!matches || !role) return undefined;
  return {
    invoiceId: args.id,
    role,
    counterparty: role === "merchant" ? args.payer : args.merchant,
    amount: args.amount,
    blockNumber: log.blockNumber,
    signingKeyVersion: args.signingKeyVersion,
    payerKeyVersion: args.payerKeyVersion,
    status: stored.status,
  };
}
