# Architecture · Vila Estelar Bill Settlement

This document describes the full stack: the Soroban contract, the asset it escrows, the Caatinga workflow that builds and deploys it, the payout agent, the bill-line validator, the Stark Bank integration, and how failures are handled. The last section lists what is real and what is simulated.

## Where this fits

Vila Estelar is a set of steps toward one goal: a community decides which household bills matter, then pays them.

1. **Vote** (upstream, [`acg0606/lifeline-stellar` · `main`](https://github.com/acg0606/lifeline-stellar)): ZK-private household priorities; verifier contract `CBOZV4IIHUKP4W66W3Y2UTOCTBWQYZLZ4YXNDSRGDCJK3I2UDWUC4QEQ`.
2. **Recovery payments** (upstream, [branch `caatinga/195e5261`](https://github.com/acg0606/lifeline-stellar/tree/caatinga/195e5261)): supporters fund a registered bill in XLM; recovery contract `CAQ4EYDJTFED6WO6W4B4SVNTMIDG67JHP7OVGMDQGVFE2GHCH4HSKAHQ`.
3. **Bill settlement** (this repo): the funded XLM stays in escrow until a payout agent proves the bill was actually paid on a Brazilian payment rail, and goes back to supporters if it was not.

This repo reuses patterns from step 2 (the native SAC as the escrow asset, TTL renewal, the Caatinga config shape and evidence layout) and adds the parts step 2 does not have: the lock/settle/refund state machine, a receipt commitment, the agent and the rail adapters.

## Diagram

```mermaid
flowchart LR
  subgraph Supporters
    A[Ana] & B[Bruno]
  end
  subgraph Stellar Testnet
    SAC[(Native XLM SAC<br/>CDLZFC3S…)]
    C[[settlement contract<br/>CCBD2S6Y…]]
  end
  subgraph Off-chain
    ADM[Admin<br/>registers bills via ctg invoke]
    AG[Payout agent<br/>Node · agent/]
    V[Line validator<br/>agent/boleto.mjs]
    ST[(Agent store<br/>.local/agent-state.json)]
  end
  subgraph Payment rail
    SB[Stark Bank sandbox<br/>BoletoPayment / UtilityPayment]
    MK[Mock gateway<br/>SIMULATED]
  end
  BEN[Beneficiary<br/>utility / landlord]

  ADM -- register_bill(id, doc_hash, goal, brl_cents, due) --> C
  A & B -- contribute --> C
  C <-- transfer --> SAC
  AG -- read bill / lock_payout / settle / fail_payout --> C
  AG --> V
  AG <--> ST
  AG -- preview, pay, poll, receipt --> SB
  AG -. demo / failure runs .-> MK
  SB -- webhook (Digital-Signature) --> AG
  SB -- BRL --> BEN
  A & B -- refund / expire_lock --> C
```

```mermaid
stateDiagram-v2
  [*] --> Funding: register_bill (admin)
  Funding --> Funding: contribute (partial)
  Funding --> Funded: contribute reaches goal
  Funded --> Locked: lock_payout (agent, window 2..17280 ledgers, attempts+1)
  Locked --> Settled: settle(receipt_hash, gateway_ref) before lock_expires → escrow to agent
  Locked --> Funded: fail_payout(retry=true)
  Locked --> Refunding: fail_payout(retry=false)
  Locked --> Funded: expire_lock (anyone, after lock_expires)
  Funding --> Refunding: cancel_bill (admin)
  Funded --> Refunding: cancel_bill (admin)
  Refunding --> Refunding: refund (each supporter, own share)
  Settled --> [*]
```

## Money flow

The agent **fronts** the BRL on the rail and is **reimbursed** in XLM on `settle`. Supporters' XLM never leaves the contract until one of two things happens: the agent commits a receipt inside an active lock (escrow → agent), or the bill moves to `Refunding` (escrow → each supporter, only their own share). Nobody, including the admin, can withdraw escrow to an arbitrary address.

BRL amounts are **metadata**. `brl_cents` is stored on-chain and checked by the agent against the line; the XLM `goal` is computed off-chain at a **fixed demo rate of R$ 2.00 / XLM** (`DEMO_BRL_PER_XLM` in `scripts/settlement/lib.mjs`). A production version would quote the rate at registration (e.g. a Reflector oracle or an anchor quote) or escrow a BRL stablecoin; see [risk.md](settlement/risk.md).

## 1. Contract · `contracts/settlement`

Rust, `soroban-sdk` 27.0.6, built for `wasm32v1-none` with Rust 1.91.1. Release profile matches upstream (`opt-level = "z"`, LTO, `panic = "abort"`, overflow checks on).

| Function | Who | Effect |
|---|---|---|
| `__constructor(admin, asset, agent)` | deployer | Stores roles and the escrow asset (the native SAC) |
| `register_bill(id, doc_hash, goal, brl_cents, due_date)` | admin | New bill in `Funding`. `doc_hash` = SHA-256 of the canonical off-chain document |
| `contribute(donor, id, amount)` | any supporter | `donor.require_auth()`, SAC `transfer` donor → contract; rejects more than the remaining amount (`ExceedsRemaining`); turns `Funded` at goal |
| `lock_payout(id, window)` | agent | `Funded → Locked`, `lock_expires = now + window`, `attempts += 1` |
| `settle(id, receipt_hash, gateway_ref)` | agent | Only while `Locked` and `ledger ≤ lock_expires`; records the receipt and transfers the whole escrow to the agent |
| `fail_payout(id, reason, retry)` | agent | `Locked → Funded` (retry) or `Locked → Refunding` |
| `expire_lock(id)` | anyone | After `lock_expires`: `Locked → Funded`, so a stuck agent cannot hold funds |
| `cancel_bill(id)` | admin | `Funding/Funded → Refunding` |
| `refund(donor, id)` | supporter | In `Refunding`: returns that donor's share, zeroes it |
| `bill`, `share`, `asset`, `agent`, `admin` | read | Views |

Storage: instance (roles, asset), persistent `Bill(id)` and `Share(id, donor)`; TTLs are extended on every touch (pattern copied from the upstream recovery contract). Events (`#[contractevent]`): `Registered`, `Contributed`, `Locked`, `Settled`, `PayoutFailed`, `LockExpiredEvent`, `Cancelled`, `Refunded`.

Errors: `1 InvalidGoal · 2 BillExists · 3 UnknownBill · 4 InvalidAmount · 5 ExceedsRemaining · 6 WrongStatus · 7 LockActive · 8 LockExpired · 9 InvalidWindow · 10 NothingToRefund · 11 TransferFailed`. The agent maps the numeric code back to a name (`agent/chain.mjs → ERRORS`).

Tests (`contracts/settlement/src/test.rs`, 6): escrow + settle, failure with retry then refund, stale lock expiry, validation guards, settle without a lock panics, role checks.

## 2. Asset · native XLM through the Stellar Asset Contract

The escrow asset is the native XLM SAC on testnet, `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`, set by the constructor (`SETTLEMENT_ASSET` can point at a different SAC, e.g. a BRL stablecoin, without code changes). The contract only calls `token::Client::transfer`; balances in the evidence are read with the SAC's `balance`.

## 3. Caatinga workflow

`@caatinga/cli` and `@caatinga/core` 3.14.1 (pinned exactly), Stellar CLI 28.0.0.

| Step | Command | Notes |
|---|---|---|
| Scaffold | `ctg init --minimal` | Then renamed `app` → `settlement` |
| Check | `ctg doctor --network testnet --source settlement-admin` | Needs `@stellar/stellar-sdk ≥ 16.0.1` in practice (see FRICTION.md) · output in `evidence/settlement/doctor.txt` |
| Build | `ctg build settlement` | WASM sha256 is compared with the on-chain hash |
| Upload | `stellar contract upload` | `ctg estimate deploy` needs the WASM on the network first |
| Estimate | `ctg estimate deploy settlement` | Compared with the charged fee in `deployment.json` |
| Deploy | `ctg deploy settlement --force` | Constructor args come from `caatinga.config.ts → deployArgs`; writes `caatinga.artifacts.json` |
| Generate | `ctg generate` | Skipped: no frontend configured (bindings are not needed by the Node agent) |
| Read | `ctg read settlement.bill --id <id>` | Used after every run |
| Invoke | `ctg invoke settlement.register_bill …` | The admin registers bills through Caatinga; the hash is recovered from Horizon because `ctg invoke` does not print it |

Identities are Stellar CLI keys (`settlement-admin`, `settlement-agent`, `supporter-ana`, `supporter-bruno`) funded by Friendbot in `scripts/settlement/deploy.mjs`. Secret keys stay in `~/.config/stellar`; scripts load them in memory with `stellar keys secret` and never write them out.

## 4. Payout agent · `agent/`

Node ≥ 22, ESM, `@stellar/stellar-sdk` 17.5.0.

- **`chain.mjs` · `SettlementChain`**: builds each invocation, simulates it against Soroban RPC (`https://soroban-testnet.stellar.org`), and stops there if preflight fails (returning the contract error name, no fee). Otherwise it assembles the transaction, signs it, **saves the hash to the store before sending**, sends, and polls `getTransaction`. Fees come from `rpc.inspectChargedFees` (charged total, resource/rent breakdown, refund).
- **`payout-agent.mjs` · `PayoutAgent.process(id, doc)`**:
  1. Reads the bill and verifies the document: valid line, `sha256(canonical doc) == doc_hash`, line amount == `brl_cents`. Any mismatch → refuse to pay.
  2. `Funded` → `lock_payout`.
  3. Picks the payment to use, in order: one already `paid` for this bill, one still `pending` from an earlier attempt, or a new one. A new payment is only created if at least `safetyLedgers` remain before `lock_expires`, and only after asking the gateway for any payment tagged `vila-<contract8>-<id>` (so a lost local store cannot cause a second payment).
  4. Polls the rail (a webhook handler calls the same transition).
  5. `paid` → fetch receipt → `settle(id, sha256(receipt), payment.id)`. `failed` → `fail_payout('gw_failed', retry)`. Still pending → return `gateway-pending`, keep the payment on record.
- **`reconcile()`**: confirms every hash saved before submission whose outcome was never observed (crash, timeout).
- **`store.mjs`**: atomic JSON file (`.local/agent-state.json`, git-ignored) with payments per bill/attempt and pending hashes.

## 5. Bill-line validation · `agent/boleto.mjs`

Pure functions, no dependencies, 7 tests (`tests/boleto.test.mjs`) and a CLI (`npm run boleto -- "<line>"`).

- **Bank boleto** (47-digit *linha digitável* ↔ 44-digit barcode): three fields with mod-10 check digits, general check digit mod-11 (weights 2–9, results 0/10/11 → 1), due-date factor + 10-digit amount.
- **Collection slip** (*arrecadação/concessionária*, 48 digits, starts with `8`): the 3rd digit (value id) selects mod-10 (`6`, `7`) or mod-11 (`8`, `9`) for the four block digits and the general digit; segment (4 = telecom, 3 = energy, 2 = sanitation…), issuer id and amount are decoded.
- **Due-date factor**: days since 1997-10-07; FEBRABAN reset it to 1000 on **2025-02-22**, so factors repeat. The decoder takes the candidate date closest to the reference date (today).
- Cross-checked against `@mrmgomes/boleto-utils` on 1,000 generated lines: check digits agree. That library does not verify the bank general digit and misreads lines whose amount tail is zero, so it was used as a cross-check, not a dependency.

The sample bills in `agent/samples.mjs` are **synthetic**: valid layouts and check digits, no real issuer or person.

## 6. Payment rail · Stark Bank (sandbox) and the mock

Both adapters expose the same interface: `preview(line)`, `findPayment({kind, tags})`, `pay(...)`, `getPayment({kind, id})`, `receipt({kind, id})`.

### Stark Bank adapter · `agent/gateways/starkbank.mjs` (real integration code, not yet run against the sandbox)

- **SDK**: official `starkbank` Node SDK 2.44.0, environment `sandbox` (the adapter refuses anything else).
- **Auth**: a *Project* created in the sandbox web banking ([web.sandbox.starkbank.com](https://web.sandbox.starkbank.com)) with an ECDSA **secp256k1** key pair; the public key is registered with Stark Bank, the private key stays with the agent. The SDK signs each request (`Access-Id: project/<id>`, `Access-Time`, `Access-Signature` over `accessId:accessTime:body`). Env: `STARKBANK_PROJECT_ID`, `STARKBANK_PRIVATE_KEY` (PEM), optional `STARKBANK_ENVIRONMENT=sandbox`.
- **Endpoints** (base `https://sandbox.api.starkbank.com/v2`):

| Purpose | SDK call | HTTP |
|---|---|---|
| Who will receive, how much, is it payable | `paymentPreview.create` | `POST /payment-preview` |
| Pay a bank boleto (47 digits) | `boletoPayment.create` (`line`, `taxId`, `amount`, `tags`) | `POST /boleto-payment` |
| Pay a utility slip (48 digits) | `utilityPayment.create` (`line`, `tags`) | `POST /utility-payment` |
| Idempotency lookup | `boletoPayment.query({tags})` / `utilityPayment.query` | `GET /boleto-payment?tags=` |
| Status | `boletoPayment.get(id)` | `GET /boleto-payment/:id` (`created → processing → success \| failed \| canceled`) |
| Receipt | `boletoPayment.pdf(id)` | `GET /boleto-payment/:id/pdf` → SHA-256 committed on-chain |
| Sandbox test bill | `boleto.create` | `POST /boleto` (issues a boleto the sandbox can then pay) |
| Webhooks | `event.parse({content, signature})` | Subscriptions `boleto-payment`, `utility-payment`; body verified against Stark Bank's public key with the `Digital-Signature` header |

- **Status mapping**: `success → paid`, `failed`/`canceled → failed`, anything else → `pending`.
- **Sandbox limits**: the sandbox settles payments only for lines it recognises, so when `GATEWAY=starkbank` the demo issues a sandbox boleto first and pays that line. Utility (48-digit) slips cannot be produced in the sandbox; they run through the mock.

### Mock adapter · `agent/gateways/mock.mjs` (SIMULATED)

No bank is contacted. Same interface and lifecycle (`created → processing → success | failed`), with per-payment scenarios `success`, `fail` and `stall`, plus `resolve(id, scenario)` to simulate a rail recovering. Every object has `simulated: true`; receipts are JSON whose body says it is simulated. State lives in `.local/mock-gateway.json`.

## 7. Failure handling

| Situation | What happens | Demonstrated |
|---|---|---|
| Over-contribution | Rejected in preflight (`ExceedsRemaining`), nothing sent | payment run |
| Document tampered / amount mismatch | Agent refuses before locking | `tests/agent.test.mjs` |
| Rail rejects the payment | `fail_payout(retry=false)` → `Refunding` → supporters `refund` | failure run A |
| Double refund | Rejected in preflight (`NothingToRefund`) | failure run A |
| Agent crashes after sending a tx | Hash was saved first; `reconcile()` confirms it | failure run A (Bruno's refund) |
| Rail stalls past the lock | `settle` refused (`LockExpired`); anyone calls `expire_lock` → `Funded` | failure run B |
| Retry after a stalled payment | Agent reuses the in-flight payment; never creates a second one | failure run B, agent tests |
| Agent loses its local store | Gateway tag query finds the existing payment | `tests/agent.test.mjs` |
| Lock too short to pay safely | Agent does not start a payment | `tests/agent.test.mjs` |

## Real vs simulated

| Component | Status | Detail |
|---|---|---|
| Soroban contract, deploy, all state transitions | **Real** (Stellar Testnet) | Contract `CCBD2S6Y…`, hashes in [evidence/settlement](../evidence/settlement/README.md) |
| XLM escrow, contributions, settle transfer, refunds | **Real** (testnet XLM, no real value) | Native SAC; balances recorded before/after |
| Caatinga build/estimate/deploy/read/invoke | **Real** | Output captured in evidence |
| Network fees | **Real** | `fee_charged` per tx, see [costs.md](settlement/costs.md) |
| Bill-line validation | **Real** | FEBRABAN rules, tested |
| Payout agent logic (locking, idempotency, reconciliation) | **Real** | Ran against testnet |
| Stark Bank adapter | **Real code, not yet executed** | Needs a sandbox project id + private key ([operations.md](settlement/operations.md)) |
| Asaas adapter | **Real code, executed against the sandbox** | `agent/gateways/asaas.mjs`; run in [evidence/settlement/asaas-payment-run.json](../evidence/settlement/asaas-payment-run.json) |
| Payment rail in the recorded runs | **SIMULATED** (mock runs) / **real Asaas sandbox** (Asaas run) | Mock gateway; no BRL moved. Asaas run: real sandbox boleto issued, bill payment created, stays PENDING — the Asaas sandbox does no real bank clearing, so the final FAILED status after creation is expected there (see [FRICTION.md](../FRICTION.md) §13) |
| Payment receipts in the recorded runs | **SIMULATED** | JSON from the mock; their hashes are really on-chain. The Asaas run produced no receipt (payment never reached PAID) |
| Bill documents | **SIMULATED** (synthetic) | Valid check digits, fictitious issuers |
| BRL → XLM conversion | **SIMULATED** (fixed demo rate) | R$ 2.00 per XLM, not a market price |
| Votes choosing which bill to pay | Upstream | lifeline-stellar `main`; this repo registers bills directly |
