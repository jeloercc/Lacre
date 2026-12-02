---
name: verify
description: Runs every Lacre check (build, Shanghai check, unit tests, tests against the real tUSD8, typecheck and package tests) and reports one result per check. Use it before marking a step done and before each large commit.
allowed-tools: Bash(make build) Bash(make test) Bash(make test-fork) Bash(pnpm -r typecheck) Bash(pnpm -r test) Bash(pnpm --filter @lacre/agent test:fork)
---

Run these checks in order from the repo root. Don't stop at the first failure: run them all and report each one.

1. `make build`: compiles and checks that the bytecode is Shanghai-safe.
2. `make test`: contract unit tests.
3. `make test-fork`: tests against the real tUSD8 on a copy of Aevum. If it fails with a DNS or connection error for `rpc-test.qday.info`, say so and point the user to `CLAUDE.local.md`. Don't count it as a code failure, but don't count it as passed either.
4. `pnpm -r typecheck`
5. `pnpm -r test`: tests for the TypeScript packages (`packages/lacre-crypto`, `web`, `agent`) that already exist.
6. `pnpm --filter @lacre/agent test:fork`: the agent's signer, payment and stdio tests, with its coverage gate. Needs `make fork` running (127.0.0.1:8555); if it isn't, say so and don't count it as passed.

If a command or package doesn't exist yet, report it as "doesn't exist yet" instead of failing or passing it.

At the end, show a table with: check, result (pass, fail, doesn't exist yet, or blocked by the network) and, if it failed, the first useful line of the error. A plan step can only be marked done when every check that applies passes.
