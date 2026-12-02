# lacre-mcp: the Lacre payment agent

A stdio MCP server with one tool, `lacre_pay_invoice`. It pays a Lacre invoice in tUSD8 from the agent's own wallet, only if every check passes. Design and decisions: `docs/plans/step-7-agent.md` and `docs/context/decisions.md` (decision 4).

Structure after `packages/mcp-server/src/` in the author's `pqc-sdk` repo (`tools.ts`, `handlers.ts`, keystore checks), adapted.

## What the tool does

- **Input:** only `{ "invoiceId": "0x…64 hex…" }`. The amount and merchant always come from the contract, never from the model.
- **Checks, in code, before anything is signed:**
  1. The invoice is addressed to this agent; anything else is refused before decryption.
  2. It is still open.
  3. The on-chain mandate allows it: the agent is bound to an owner, not revoked, not expired, the merchant is allowed, and the payment is within the per-invoice and daily caps. These checks read only contract storage, so an attacker's invoice is refused before anything is decrypted.
  4. The merchant's ML-DSA-65 signature verifies against the registry key.
  5. It decrypts with the agent's X-Wing key, and the text passes the strict schema.
  6. The agent has the balances, and the network's gas price is at most `MAX_GAS_PRICE` (below).
  7. A simulation with the signed authorization succeeds.
- **Output:** exactly `outcome`, `invoiceId`, `merchant`, `amount`, `dueDate`, `reason`, `transactionHash` and `explorerUrl`. The invoice's description, raw errors, keys and file paths are never returned, so text inside an invoice can't instruct the model.

## Keys, and what protects them

| File in `~/.lacre/` (folder 0700) | Mode | Read by |
| --- | --- | --- |
| `agent-evm.keystore` (Foundry keystore) | 0600 | cast only |
| `agent-evm.password` | 0600 | cast only |
| `agent-xwing.key` (32 raw bytes) | 0600 | the server, for each `open()`, zeroed right after |
| `agent.json` (config, no secrets) | 0600 | the server |

- **No raw EVM key in Node:** every signature and transaction goes through `cast --keystore … --password-file …`. Neither the raw EVM private key nor its password enters the Node process or its environment.
- **Startup checks:** the server refuses to start unless every file is a regular file owned by you, readable only by you, in a folder only you can open.
- **Honestly:** at rest this protects about as much as your file permissions (plus FileVault). Anyone who controls your user account can use the agent's keys.
- **The real limits are elsewhere:**
  - the on-chain mandate, which the owner can revoke at any time, permanently;
  - a small agent balance.
- **The mandate limits only payments made through Lacre.** Anyone holding the agent's EVM key can move its tokens directly, with a plain transfer, so the agent's balance is the hard limit. Fund it with only what it may spend.
- **The X-Wing key file has no backup.** If `agent-xwing.key` is lost, invoices already sent to the agent can no longer be opened; publish a new key and ask merchants for new invoices.
- **Memory:** the server zeroes its copy of the X-Wing key right after each `open()`, and reads the merchant's registry key before taking the secret, so the secret is not held during network calls. Copies that `@pqc-sdk/core` derives internally while decrypting can't be zeroed from outside.

## Gas price cap

The server refuses to pay (`GAS_PRICE_TOO_HIGH`) when the network quotes more than `MAX_GAS_PRICE` = **10 gwei**, and sends the same price it checked against the agent's balance.

- **Measured** on Aevum on 2026-12-01: `eth_gasPrice` returned 1 gwei on every reading, with a base fee of 7 wei.
- **Margin:** 10x the measured price, enough for normal variation.
- **Worst case:** at the payment's gas limit (250,000) one payment costs at most 0.0025 tQDAY, whatever a lying RPC or a fee spike claims. Raise the constant in `src/handlers.ts` only after measuring again.

## Setup

Requirements: Node 26 (see `.node-version`), Foundry installed with `foundryup` (the server only runs `~/.foundry/bin/cast`, never one from `PATH`, and refuses to start without it), `openssl`, and `pnpm install` done in the repo.

1. Create the agent's files. `--owner` is the account that will set the agent's mandate. On the local fork, with the Lacre address from `make deploy-lacre-fork`:

   ```sh
   agent/scripts/setup.sh --network fork --owner 0x… --lacre 0x…
   ```

   On Aevum (once Lacre's address is in `web/src/config/network.ts`): `agent/scripts/setup.sh --network aevum --owner 0x…`.

   The script never overwrites an existing agent, refuses a `~/.lacre` that is a link, removes what it created if a step fails, and sends nothing. It prints the agent's address and the exact `cast send` commands for the next steps.
2. Fund the agent: a little tQDAY for gas and only the tUSD8 it may spend.
3. Run the two printed `cast send` commands from the agent's address:
   - `publishKey`: publishes the agent's X-Wing key.
   - `acceptOwner`: names the owner given with `--owner`. This is one time and permanent: check the address before sending.
4. The owner opens the Receipts screen and sets the mandate (caps and expiry) and the allowed merchants.
5. Add the server to Claude Desktop. In `~/Library/Application Support/Claude/claude_desktop_config.json`, use absolute paths (`which node` gives the first):

   ```json
   {
     "mcpServers": {
       "lacre": {
         "command": "/absolute/path/to/node",
         "args": ["/absolute/path/to/Lacre/agent/src/index.ts"]
       }
     }
   }
   ```

   The server reads `~/.lacre/agent.json`; another path can be given with `"--config", "/absolute/path"`. On start it checks the files, and checks that the RPC is on the configured chain.

## Tests

- `pnpm --filter @lacre/agent test`: config, file checks and the MCP surface (no chain).
- `pnpm --filter @lacre/agent test:fork`: with `make fork` running. Covers the signer through cast, the payment and every refusal case, the real stdio server, and the setup script.
