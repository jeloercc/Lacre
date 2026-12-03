#!/usr/bin/env node
// Checks that the Lacre contract at an address runs exactly this repository's build (the challenge asks
// for verified source code, and the Aevum explorer doesn't verify contracts yet).
//
// 1. The artifact must come from the pinned compiler and settings (contracts/foundry.toml).
// 2. The on-chain runtime code (`cast code`) must have the same length as the build's deployedBytecode.
// 3. Immutables: the build leaves their bytes as zeros, and the deployed code has the constructor's
//    values there. Those ranges (from immutableReferences) are compared as zeros, and the on-chain value
//    of Lacre's only immutable, `token`, must be tUSD8.
// 4. Metadata: the trailing CBOR (length in the last 2 bytes) holds the hash of the exact sources and
//    settings. The code part and the metadata part are compared separately, so a mismatch says which.
// Prints MATCH (exit 0) only if everything is identical; otherwise MISMATCH with the reason (exit 1).
// Read-only: it only reads the code at the address.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const EXPECTED = { compiler: "0.8.24", evmVersion: "shanghai", optimizer: { enabled: true, runs: 200 } };
const TUSD8 = "0x456569838f1d43009a91eba4263147afd7233483";
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function args(argv) {
  const out = { artifact: "contracts/out/Lacre.sol/Lacre.json" };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, "");
    if (!["rpc", "address", "artifact"].includes(key) || argv[i + 1] === undefined) throw new Error("usage: verify-lacre.mjs --rpc <url> --address 0x... [--artifact <path>]");
    out[key] = argv[i + 1];
  }
  if (!out.rpc || !ADDRESS.test(out.address ?? "")) throw new Error("usage: verify-lacre.mjs --rpc <url> --address 0x... [--artifact <path>]");
  return out;
}

const hexBytes = (hex) => Buffer.from(hex.replace(/^0x/, ""), "hex");

export function compare(onchain, built, immutableReferences) {
  if (onchain.length === 0) return { match: false, reason: "no code at this address" };
  if (onchain.length !== built.length) return { match: false, reason: `length differs: on-chain ${onchain.length} bytes, build ${built.length} bytes` };
  const masked = Buffer.from(onchain);
  const immutables = [];
  for (const [astId, refs] of Object.entries(immutableReferences ?? {})) {
    const values = refs.map(({ start, length }) => masked.subarray(start, start + length).toString("hex"));
    if (new Set(values).size !== 1) return { match: false, reason: `immutable ${astId} has different values at its ${refs.length} positions` };
    immutables.push({ astId, value: `0x${values[0]}` });
    for (const { start, length } of refs) {
      if (!built.subarray(start, start + length).every((b) => b === 0)) return { match: false, reason: `build bytes at immutable ${astId} are not zero` };
      masked.fill(0, start, start + length);
    }
  }
  const metadataLength = built.readUInt16BE(built.length - 2) + 2;
  if (metadataLength > built.length) return { match: false, reason: "build metadata length is invalid" };
  const codeEnd = built.length - metadataLength;
  const codeMatches = masked.subarray(0, codeEnd).equals(built.subarray(0, codeEnd));
  const metadataMatches = masked.subarray(codeEnd).equals(built.subarray(codeEnd));
  if (!codeMatches) return { match: false, reason: "the executable code differs", immutables };
  if (!metadataMatches) return { match: false, reason: "the code is identical but the metadata hash differs: the sources or settings are not exactly these", immutables };
  return { match: true, immutables, codeBytes: codeEnd, metadataBytes: metadataLength };
}

function main() {
  const opts = args(process.argv.slice(2));
  const artifact = JSON.parse(readFileSync(opts.artifact, "utf8"));
  const meta = artifact.metadata;
  const compiler = meta.compiler.version.split("+")[0];
  const settings = { compiler, evmVersion: meta.settings.evmVersion, optimizer: meta.settings.optimizer };
  if (JSON.stringify(settings) !== JSON.stringify(EXPECTED)) {
    console.log(`MISMATCH: the artifact was not built with the pinned settings: ${JSON.stringify(settings)}`);
    process.exit(1);
  }
  console.log(`Build: solc ${meta.compiler.version}, evm ${settings.evmVersion}, optimizer ${settings.optimizer.runs} runs`);
  const code = execFileSync("cast", ["code", opts.address, "--rpc-url", opts.rpc], { encoding: "utf8" }).trim();
  const result = compare(hexBytes(code), hexBytes(artifact.deployedBytecode.object), artifact.deployedBytecode.immutableReferences);
  for (const { astId, value } of result.immutables ?? []) console.log(`Immutable ${astId} (token) on-chain: ${value}`);
  if (result.match) {
    const token = `0x${result.immutables[0]?.value.slice(-40)}`;
    if (result.immutables.length !== 1 || token.toLowerCase() !== TUSD8) {
      console.log(`MISMATCH: Lacre's token immutable is ${token}, expected tUSD8 ${TUSD8}`);
      process.exit(1);
    }
    console.log(`MATCH: ${opts.address} runs this build (${result.codeBytes} bytes of code and ${result.metadataBytes} bytes of metadata identical; token is tUSD8)`);
    return;
  }
  console.log(`MISMATCH: ${result.reason}`);
  process.exit(1);
}

main();
