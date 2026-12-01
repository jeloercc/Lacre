# Aevum testnet: verified facts

Main source: the official kit's README, https://github.com/qday-io/aevum-starter-kit (MIT, © 2026 PQA Labs), reviewed on 2026-11-28. If anything here contradicts the kit or the `#official-links` channel of QDay's Discord, they win.

## Network

| Item | Value |
| --- | --- |
| Chain ID | `44005` |
| RPC | `https://rpc-test.qday.info` (HTTPS only, no WebSocket) |
| Explorer | https://explorer-test.qday.info |
| Gas | tQDAY (18 decimals), about 1 gwei; 1 tQDAY covers hundreds of contract calls |
| EVM version | Shanghai |
| Local copy (`make fork`) | `127.0.0.1:8555`, chain `440050` |

## tUSD8

- Address: `0x456569838f1d43009A91ebA4263147Afd7233483`
- **6 decimals.** 1 tUSD8 = 1,000,000 base units.
- USDC-style: EIP-2612 `permit` and EIP-3009 signed transfers.
- EIP-712 domain: `name: "tUSD8"`, `version: "2"`.

## Funds

- **Discord faucet:** reacting ✅ in `#verify` gives the Verified role and unlocks a `#faucet` channel. In `#faucet`, type `/faucet`, pick the QDay Faucet command from the popup and paste the address into its `address` field. It gives **1 tQDAY + 5 tUSD8 per claim** (confirmed by the bot's messages in `#faucet`, 2026-11-30), **once per Discord account and once per address** (per the starter kit README). It also requires the Discord account to be **at least 30 days old**: for our account the bot replied "Your Discord account must be at least 30 days old to use the faucet." Our account does not meet that yet, so nothing was sent.
- **Web faucet:** https://faucet.qday.info gives only tQDAY (5 tQDAY every 24 hours), never tUSD8. It refused our addresses with "Not eligible: this address holds no ETH, USDT or USDC on Ethereum mainnet" (checked on 2026-11-30).
- So for our account, the QDay team is the only tUSD8 source until the account is 30 days old; see the status line under step 5 in `CLAUDE.md`. tUSD8 is scarce: use small amounts on the real testnet.
- **Local copy:** `make deal TO=<address>` gives 100 tUSD8 and 10 tQDAY, on `make fork` only. Use it for all testing.

## Known pitfalls (from the kit)

| Pitfall | What to do |
| --- | --- |
| Cancun opcodes (`MCOPY`, `TSTORE`/`TLOAD`, blob ops) don't exist: the contract deploys, then reverts with `invalid opcode` | `evm_version = "shanghai"`. `make build` runs `tools/check-shanghai.mjs`. Don't use OpenZeppelin's `*Transient` contracts. |
| `anvil --fork-url` runs Cancun and hides the problem | Always `--hardfork shanghai` (the Makefile already does). |
| `eth_getLogs` fails over more than 1,000 blocks | `getLogsChunked` from `@aevum-kit/aevum`; store the deploy block and each invoice's block. |
| No WebSocket | Poll over HTTPS (the default with viem's `http()`). |
| The explorer doesn't verify contracts yet | Put addresses and a link to the exact commit in the README. |
| Legacy (type 0) transactions | `--legacy` in `forge script`; `type: "legacy"` in viem. |

## Not available in this challenge

- **ERC-8004:** QDay's registry is still in internal testing and isn't open for the challenge; identity mappings go in our own contract (kit docs page).
- **Official bundler or paymaster:** none. Budgets, limits, expiry and revocation go in our own contract (kit FAQ).
- **Settling on another chain:** doesn't count. Every payment and contract must be on Aevum (for example, x402 on Base doesn't count).
- **QDay SDK (`@qday-io/sdk`, `@qday-io/cli`):** ships in Q1 2027 and is not on npm today. Use viem directly.

## License and attribution (from the kit)

- A permissive license on our repo (MIT).
- Keep the kit's `LICENSE` and say so in the README, for example: "Based on Aevum Starter Kit (MIT, PQA Labs)".
- List third-party dependencies and their licenses in the README or a `NOTICE` file.

## Verified on the user's Mac (2026-11-28)

`make check` on the unmodified kit: build OK and Shanghai-safe, 11 of 11 unit tests, **3 of 3 tests against the real tUSD8** (`test_realTusd8_approveAndPay`, `test_realTusd8_domain`, `test_realTusd8_payWithAuthorization`) and a clean typecheck. Tools: Node 26.13.0, pnpm 10.8.1, Foundry 1.10.1, Claude Code 2.1.328.

## Security on QDay's Discord

The team never sends the first direct message. Official links, RPC endpoints and addresses are only in `#official-links`. If MetaMask shows a red warning, QDay says it is a false positive only on `https://aevum-starter-kit.vercel.app/`.
