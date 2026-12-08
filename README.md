# Vila Estelar · Bill Settlement

**Escrowed payment of Brazilian household bills on Stellar.** Supporters fund a bill (*conta de luz*, *água*, *aluguel*) in XLM. The money stays in a Soroban contract until a payout agent pays the bill on a Brazilian payment rail and commits the receipt on-chain. If the payment fails, every supporter gets their share back.

Built for the GrantFox Caatinga Bounties lane **Payments & Real-World Assets (Brazil)**, with the [Caatinga](https://www.npmjs.com/package/@caatinga/cli) toolchain, on **Stellar Testnet only**.

> **What is real and what is simulated.** The contract, the XLM escrow, every state transition, the fees and the agent logic are real Stellar Testnet transactions. The payment rail in the recorded runs is a **SIMULATED** mock gateway (the Stark Bank sandbox adapter is written but no credentials were available), the bill documents are **synthetic** lines with valid check digits, and BRL is converted at a **fixed demo rate of R$ 2.00 per XLM**. Full table: [docs/architecture.md → Real vs simulated](docs/architecture.md#real-vs-simulated).

## Part of Vila Estelar

| Step | Repo | Testnet contract |
|---|---|---|
| 1. Households vote on priorities (ZK) | [acg0606/lifeline-stellar · `main`](https://github.com/acg0606/lifeline-stellar) | verifier `CBOZV4IIHUKP4W66W3Y2UTOCTBWQYZLZ4YXNDSRGDCJK3I2UDWUC4QEQ` |
| 2. Supporters fund a recovery bill | [acg0606/lifeline-stellar · `caatinga/195e5261`](https://github.com/acg0606/lifeline-stellar/tree/caatinga/195e5261) | recovery `CAQ4EYDJTFED6WO6W4B4SVNTMIDG67JHP7OVGMDQGVFE2GHCH4HSKAHQ` |
| **3. The bill is paid and settled** | **this repo** | settlement [`CCBD2S6YFGLHUX623EFYXPZJJXXEZTCVQBIMHVZFCLUSM5BHT3VVJL36`](https://stellar.expert/explorer/testnet/contract/CCBD2S6YFGLHUX623EFYXPZJJXXEZTCVQBIMHVZFCLUSM5BHT3VVJL36) |

This repo reuses patterns from step 2 (native XLM SAC as the escrow asset, TTL renewal, Caatinga config and evidence layout) and adds escrow with lock/settle/refund, a receipt commitment, the payout agent, the bill-line validator and the payment-rail adapters.

## How it works

```mermaid
sequenceDiagram
  participant Admin
  participant Supporters
  participant C as settlement contract
  participant Agent as payout agent
  participant Rail as payment rail (Stark Bank / SIMULATED mock)
  Admin->>C: register_bill(id, sha256(doc), goal XLM, R$ cents, due)
  Supporters->>C: contribute (XLM via SAC, escrowed)
  Note over C: Funded at goal
  Agent->>C: lock_payout(id, window)
  Agent->>Rail: preview + pay line (tagged per bill)
  Rail-->>Agent: success + receipt
  Agent->>C: settle(id, sha256(receipt), gateway_ref) → escrow to agent
  alt rail fails
    Agent->>C: fail_payout → Refunding
    Supporters->>C: refund (own share)
  else rail stalls past the lock
    Supporters->>C: expire_lock → Funded (agent retries with the same payment)
  end
```

Full stack, state machine and Stark Bank integration: **[docs/architecture.md](docs/architecture.md)**.

## Quick start

```bash
npm install
npm test                 # contract (cargo) + agent/validator (node --test)
npm run deploy           # Friendbot identities, ctg build, upload, ctg estimate deploy, ctg deploy
npm run demo:payment     # register → fund → lock → pay → settle
npm run demo:failure     # rail fails → refunds; rail stalls → expire_lock → settle without paying twice
npm run boleto -- "<linha digitável>"
```

Needs Node ≥ 22, Rust 1.91.1 with `wasm32v1-none`, Stellar CLI 28. Details, Stark Bank sandbox setup and the runbook: [docs/settlement/operations.md](docs/settlement/operations.md).

## Requirement → Where to verify

| Requirement | Where to verify |
|---|---|
| Soroban contract with escrow, settle with receipt hash, failure, lock expiry, refund | [`contracts/settlement/src/lib.rs`](contracts/settlement/src/lib.rs) |
| Contract tests | [`contracts/settlement/src/test.rs`](contracts/settlement/src/test.rs) · `npm run test:contract` (6 passing) |
| Built and deployed with Caatinga (`ctg doctor/build/estimate deploy/deploy/read/invoke`) | [`scripts/settlement/deploy.mjs`](scripts/settlement/deploy.mjs), [`caatinga.config.ts`](caatinga.config.ts), [`caatinga.artifacts.json`](caatinga.artifacts.json), [`evidence/settlement/doctor.txt`](evidence/settlement/doctor.txt) |
| Deployed contract on testnet | [stellar.expert · CCBD2S6Y…](https://stellar.expert/explorer/testnet/contract/CCBD2S6YFGLHUX623EFYXPZJJXXEZTCVQBIMHVZFCLUSM5BHT3VVJL36) · [`evidence/settlement/deployment.json`](evidence/settlement/deployment.json) (WASM hash matches local build) |
| Real testnet transactions, end to end | [`evidence/settlement/README.md`](evidence/settlement/README.md) (every hash linked) · [`payment-run.json`](evidence/settlement/payment-run.json) |
| Failure path: rail fails → funds back | [`failure-run.json → scenarioA`](evidence/settlement/failure-run.json) (both supporters' principal returned) |
| Partial state: timeout → `expire_lock` → no double payment | [`failure-run.json → scenarioB`](evidence/settlement/failure-run.json) (`gatewayPaymentsCreated: 1`) |
| Brazilian bill validation (47/48 digits, check digits, amount, due date, 2025 factor reset) | [`agent/boleto.mjs`](agent/boleto.mjs) · [`tests/boleto.test.mjs`](tests/boleto.test.mjs) |
| Payout agent with per-bill idempotency and crash reconciliation | [`agent/payout-agent.mjs`](agent/payout-agent.mjs), [`agent/chain.mjs`](agent/chain.mjs), [`agent/store.mjs`](agent/store.mjs) · [`tests/agent.test.mjs`](tests/agent.test.mjs) |
| Brazilian payment-rail integration | [`agent/gateways/starkbank.mjs`](agent/gateways/starkbank.mjs) (Stark Bank sandbox, real SDK code, not yet run) · [`agent/gateways/mock.mjs`](agent/gateways/mock.mjs) (SIMULATED, used in the runs) |
| Costs: Caatinga estimate vs charged, preflight vs `fee_charged` per call | [`docs/settlement/costs.md`](docs/settlement/costs.md) |
| Operations and runbook | [`docs/settlement/operations.md`](docs/settlement/operations.md) |
| Risk analysis | [`docs/settlement/risk.md`](docs/settlement/risk.md) |
| Architecture, full stack, real vs simulated | [`docs/architecture.md`](docs/architecture.md) |
| Tooling friction | [`FRICTION.md`](FRICTION.md) |
| Demo video script (≤ 3 min) | [`docs/demo-video-script.md`](docs/demo-video-script.md) |

## Key numbers (testnet, measured)

| | |
|---|---|
| Deploy: `ctg estimate deploy` vs charged | 1,026,143 vs 888,620 stroops |
| Settle a bill with two supporters (all calls) | 2,261,533 stroops ≈ 0.226 XLM |
| Rejected-in-preflight calls | 0 (never sent) |

## Repository layout

```
contracts/settlement/   Soroban contract + tests
agent/                  payout agent, chain client, store, boleto validator, samples, gateways/
scripts/settlement/     deploy, demo-payment, demo-failure, inspect-boleto
evidence/settlement/    testnet evidence (tx hashes, receipts, ctg output)
docs/                   architecture, settlement/{operations,costs,risk}, demo video script
```

## Safety

Testnet and sandbox only; no real funds. Secret keys live in the Stellar CLI keystore and environment variables and are never committed or printed. Sample bills are synthetic; do not pay them.

## License

MIT, see [LICENSE](LICENSE). Patterns adapted from [acg0606/lifeline-stellar](https://github.com/acg0606/lifeline-stellar) (same author).
