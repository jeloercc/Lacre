# QDay: what matters for Lacre

Source: QDay whitepaper v2.1, https://community.qday.io/guide/qday-whitepaper.html (reviewed on 2026-11-26). Official links: the `#official-links` channel of QDay's Discord.

## Current state

Today, Aevum accounts are ECDSA, like on any EVM chain. Native post-quantum accounts and contracts arrive in Phase 2.

| Date (whitepaper) | Milestone |
| --- | --- |
| 2026 Q4 | Phase 2 development starts |
| 2027 Q1 | Phase 1.5 (enhanced payments) on mainnet |
| 2027 Q2 | Phase 2, native PQ, on testnet |
| 2027 Q4 | Phase 2, native PQ, on mainnet |

**What to say in the README:** Lacre protects invoice content and authorship with post-quantum cryptography today. The paying wallet stays ECDSA until QDay's Phase 2.

## The `pq_` convention (section 5.4)

QDay defines that a post-quantum function is prefixed with `pq_` and takes the signature as its first parameter, for example `pq_transfer(bytes pq_sig_data, address to, uint256 value)`. According to the whitepaper, if the signature is generated in QDay's standard format, their nodes will verify it automatically with a built-in mechanism.

**Why Lacre does not use it:** QDay's signature format is not published and is not ML-DSA-65. If we name functions with `pq_` today, once Phase 2 arrives the nodes could try to verify our signatures with their format and reject the calls. It is documented as a migration path in the roadmap.

## QDay research areas that Lacre fits (section 7.5)

- **Post-quantum agent wallets** with spending limits and time-bounded access windows. Lacre applies this with the agent mandate in the contract.
- **On-chain agent identity (ERC-8004).** Lacre uses its own key registry while QDay's is not open.
- **Privacy layer for institutional payments:** they are investigating ZK shielded pools where amounts and counterparties are hidden from public observers but remain verifiable by authorized auditors. Lacre applies the idea to invoice **content**. The amount and addresses of the tUSD8 payment remain public: do not claim they are private.

## Challenge narrative

The whitepaper presents quantum-resistant agentic commerce as a key research direction: agents that hold balances and make payments need secure keys and wallets.
