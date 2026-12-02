# Third-party notices

## Lacre and the Aevum Starter Kit

Lacre is based on [Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) (MIT, © 2026 PQA Labs),
starting from commit `e87bcff10fbaffcc920df658b2fdf79b4586b277`. The kit's [LICENSE](LICENSE) is kept unchanged,
and its git history is kept in this repository; Lacre's own work is in the commits after that one.

The kit's dependencies are listed under "The kit" below; the ones Lacre adds are listed in the next section.

## Dependencies added by Lacre

Installed from npm and pinned in `pnpm-lock.yaml`. None of their code is copied into this repository.
Versions and licenses were read from each package's own `package.json`.

| Package | Version | License | Kind | Used in | Source |
|---|---|---|---|---|---|
| @pqc-sdk/core | 0.12.0 | MIT | direct | packages/lacre-crypto | https://github.com/jeloercc/pqc-sdk |
| @noble/hashes | 2.4.0 | MIT | direct | packages/lacre-crypto | https://github.com/paulmillr/noble-hashes |
| @noble/post-quantum | 0.7.1 | MIT | via @pqc-sdk/core | packages/lacre-crypto | https://github.com/paulmillr/noble-post-quantum |
| @noble/curves | 2.4.0 | MIT | via @pqc-sdk/core | packages/lacre-crypto | https://github.com/paulmillr/noble-curves |
| @noble/ciphers | 2.4.0 | MIT | via @pqc-sdk/core | packages/lacre-crypto | https://github.com/paulmillr/noble-ciphers |
| @types/node | 22.10.0 | MIT | direct (dev) | packages/lacre-crypto | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/node | 22.20.5 | MIT | direct (dev) | web, agent, packages/aevum | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @modelcontextprotocol/sdk | 1.32.2 | MIT | direct | agent | https://github.com/modelcontextprotocol/typescript-sdk |
| zod | 4.6.7 | MIT | direct | agent | https://github.com/colinhacks/zod |
| @playwright/test | 1.65.1 | Apache-2.0 | direct (dev) | web (end-to-end tests) | https://github.com/microsoft/playwright |
| esbuild | 0.28.2 | MIT | direct (dev) | tools/argon2-bench (own lockfile, outside the workspace) | https://github.com/evanw/esbuild |
| @noble/hashes | 2.4.0 | MIT | direct | tools/argon2-bench (own lockfile) | https://github.com/paulmillr/noble-hashes |
| ws | 8.23.1 | MIT | via viem; pinned by an override in the root `package.json` (GHSA-37g9-w4hg-h9qr) | all | https://github.com/websockets/ws |
| undici-types | 6.20.0 | MIT | via @types/node (dev) | packages/lacre-crypto | https://github.com/nodejs/undici |

`@pqc-sdk/core` is the author's own SDK, published before the challenge and used here as a dependency.
It has no external audit and is not FIPS 140-3 validated.

The agent's structure (one tool, handlers, keystore checks) follows `packages/mcp-server/src/` in the author's `pqc-sdk` repository; no code was copied from it.

Lacre also uses `viem`, `tsx` and `typescript` at the kit's versions (listed below). The Lacre web app removed
the kit's `@rainbow-me/rainbowkit`, `wagmi` and `@tanstack/react-query` (injected wallets only, through `viem`)
and upgraded `next` from the kit's 16.4.3 to 16.4.6.

## The kit

Aevum Starter Kit is MIT licensed (see [LICENSE](LICENSE)). It builds on the open-source projects below.
None of their code is copied into this repository: the Solidity libraries are git submodules that keep
their own LICENSE files, and the JavaScript packages are installed from npm.

## Solidity libraries (`contracts/lib`, git submodules)

| Project | Version | License | Source |
|---|---|---|---|
| forge-std | v1.9.6 | MIT or Apache-2.0 | https://github.com/foundry-rs/forge-std |
| OpenZeppelin Contracts | v5.1.0 | MIT | https://github.com/OpenZeppelin/openzeppelin-contracts |

## JavaScript packages (direct dependencies)

| Package | Version | License | Used in |
|---|---|---|---|
| next | 16.4.6 | MIT | web |
| react, react-dom | 19.2.0 | MIT | web |
| viem | 2.57.12 | MIT | web, examples, packages/aevum, agent |
| tsx | 4.23.15 | MIT | examples (dev) |
| typescript | 5.9.3 | Apache-2.0 | all (dev) |

Their own dependencies carry their own licenses. To list them all, run `pnpm licenses list` in the repo root.
