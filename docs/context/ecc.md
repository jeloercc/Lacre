# ECC in Lacre

ECC (https://github.com/affaan-m/ECC, MIT) is the set of skills, agents, commands and hooks the user has available in Claude Code. Reviewed on 2026-11-28 (commit `4adeee6`).

## Installation (one path only; don't mix)

- Inside Claude Code: `/plugin marketplace add https://github.com/affaan-m/ECC`, then `/plugin install ecc@ecc`.
- Or the guided setup: `npx ecc-universal@2.2.3 setup`.
- Check with `/plugin list` that `ecc@ecc` is enabled.
- The plugin does not ship rules. If you add them, only `rules/common` and `rules/typescript`, copied to `~/.claude/rules/ecc/`. Don't run `./install.sh --profile full` on top of the plugin.
- Plugin skills are invoked with the plugin prefix: `/ecc:<name>`.
- Its hooks load automatically. GateGuard stops destructive commands (`rm`, forced `git checkout`, destructive `find -exec`) before they run.

Official sources only: the GitHub repo, the `ecc@ecc` plugin, the npm packages `ecc-universal` and `ecc-agentshield`, and https://ecc.tools.

## What to use in each step

| Step | ECC skills | ECC agents |
| --- | --- | --- |
| Always, when starting something new | `search-first`, `documentation-lookup` | `planner` |
| 3. Contracts | `tdd-workflow`, `security-review`, `evm-token-decimals` (tUSD8 has 6 decimals), `defi-amm-security` (only what applies: reentrancy, CEI ordering, admin controls and integer math) | `tdd-guide`, `security-reviewer`, `code-reviewer` |
| 4. Crypto package | `tdd-workflow`, `typescript-patterns`, `security-review` | `typescript-reviewer`, `security-reviewer` |
| 6. Web app | `nextjs-turbopack`, `frontend-patterns`, `frontend-a11y`, `e2e-testing`, `security-review` | `react-reviewer`, `e2e-runner` |
| 7. MCP agent | `mcp-server-patterns`, `agent-security-hardening`, `mcp-dependency-review` | `security-reviewer`, `silent-failure-hunter` |
| 8. Submission | `verification-loop` | `doc-updater` |
| Before each large commit | `verification-loop`, `git-workflow` | `code-reviewer` |

ECC's common rules require TDD and at least 80% coverage: compatible with Lacre.

## What not to use

- **`agent-payment-x402`:** it settles on Base, X Layer or Solana. In this challenge every payment must be on Aevum.
- Any skill that adds external services, relayers or servers to the web app: it conflicts with decisions 3 and 7.

If an ECC skill contradicts `CLAUDE.md` or `docs/context/decisions.md`, Lacre's decisions win. Tell the user about the conflict.
