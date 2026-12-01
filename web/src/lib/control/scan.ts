// Event scans for the Receipts screen (task 9, addition 4): only from the app's own RPC, from the Lacre
// deploy block, in chunks of at most 1,000 blocks (Aevum's eth_getLogs limit), strict decoding, and
// only logs whose address is the Lacre contract. Progress is reported and a scan can be stopped.
// Same chunk size as getLogsChunked in packages/aevum, which has no stop, strict decoding or address check.
import { isAddressEqual, type Address, type PublicClient } from "viem";
import { MAX_LOG_RANGE, lacreAbi } from "@aevum-kit/aevum";
import { ControlError } from "./errors.ts";

export { ControlError, type ControlErrorCode } from "./errors.ts";

export const LOG_CHUNK = MAX_LOG_RANGE;

type LacreEventName = "InvoiceCreated" | "InvoicePaid" | "InvoiceCancelled" | "KeyPublished" | "KeyRevoked" | "MandateSet" | "MandateRevoked";

export interface LacreLog {
  readonly address: Address;
  readonly blockNumber: bigint;
  readonly args: Record<string, unknown>;
}

export interface ScanOptions {
  readonly client: Pick<PublicClient, "getContractEvents" | "getBlockNumber">;
  readonly lacre: Address;
  readonly eventName: LacreEventName;
  /** Indexed-argument filters, applied by the RPC. */
  readonly args: Record<string, unknown>;
  /** The Lacre deploy block. Required: scanning from block 0 would take thousands of requests. */
  readonly fromBlock: bigint | undefined;
  readonly toBlock?: bigint;
  readonly signal?: AbortSignal;
  readonly onProgress?: (done: bigint, total: bigint) => void;
}

export interface ScanResult {
  readonly logs: readonly LacreLog[];
  /** False when the scan was stopped before the last block. */
  readonly complete: boolean;
}

export async function scanLacreEvents(options: ScanOptions): Promise<ScanResult> {
  const { client, lacre, eventName, args, fromBlock, signal, onProgress } = options;
  if (fromBlock === undefined) throw new ControlError("NO_DEPLOY_BLOCK");
  const end = options.toBlock ?? (await client.getBlockNumber());
  const total = end >= fromBlock ? end - fromBlock + 1n : 0n;
  const logs: LacreLog[] = [];
  for (let start = fromBlock; start <= end; start += LOG_CHUNK) {
    if (signal?.aborted) return { logs, complete: false };
    const stop = start + LOG_CHUNK - 1n > end ? end : start + LOG_CHUNK - 1n;
    const chunk = (await client.getContractEvents({
      address: lacre,
      abi: lacreAbi,
      eventName,
      args,
      fromBlock: start,
      toBlock: stop,
      strict: true,
    } as never)) as readonly (LacreLog & { removed?: boolean })[];
    for (const log of chunk) {
      const clean =
        log.args !== undefined && log.removed !== true && isAddressEqual(log.address, lacre) && log.blockNumber >= start && log.blockNumber <= stop;
      if (clean) logs.push(log);
    }
    onProgress?.(stop - fromBlock + 1n, total);
  }
  return { logs, complete: true };
}
