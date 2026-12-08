# Operations

How to run, reproduce and operate the settlement flow. Everything here targets **Stellar Testnet** and the **Asaas sandbox** (or the **Stark Bank sandbox** as an alternative) only.

## Prerequisites

| Tool | Version used | Install |
|---|---|---|
| Node.js | 24 (≥ 22) | — |
| Rust | 1.91.1 + target `wasm32v1-none` | `rustup toolchain install 1.91.1 && rustup target add wasm32v1-none` |
| Stellar CLI | 28.0.0 | `cargo install --locked stellar-cli@28.0.0` or the release binary |
| Caatinga | 3.14.1 (devDependency) | `npm install` |

## Reproduce from scratch

```bash
npm install
npm test                    # 6 contract tests + 23 agent/validator tests
npx ctg doctor --network testnet --source settlement-admin
npm run deploy              # identities + Friendbot, ctg build, upload, ctg estimate deploy, ctg deploy, read-back
npm run demo:payment        # register → contribute ×2 → lock → pay → settle
npm run demo:failure        # rail fails → refunds; rail stalls → lock expires → expire_lock → settle
npm run boleto -- "<linha digitável>"   # validate/decode any line offline
```

`npm run deploy` creates (if missing) and Friendbot-funds four Stellar CLI identities: `settlement-admin`, `settlement-agent`, `supporter-ana`, `supporter-bruno`. Secret keys stay in the Stellar CLI keystore (`~/.config/stellar`); never commit or print them. Each deploy writes a new contract ID to `caatinga.artifacts.json`; rerun both demos afterwards so the evidence matches.

Outputs: `evidence/settlement/*.json` (public, committed) and `.local/` (agent store, mock gateway state; git-ignored).

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `SETTLEMENT_ADMIN` / `SETTLEMENT_AGENT` | deploy source | Constructor roles (`caatinga.config.ts`) |
| `SETTLEMENT_ASSET` | native XLM SAC `CDLZFC3S…` | Escrow asset |
| `GATEWAY` | `mock`, or `starkbank` if `STARKBANK_PROJECT_ID` is set, or `asaas` | Payment rail |
| `ASAAS_API_KEY` | — | Asaas **sandbox** API key (`$aact_hmlg_…`); production keys are refused |
| `ASAAS_ENVIRONMENT` | `sandbox` | Anything else is refused |
| `STARKBANK_PROJECT_ID`, `STARKBANK_PRIVATE_KEY` | — | Stark Bank sandbox credentials (PEM key; `\n` escapes accepted) |
| `STARKBANK_ENVIRONMENT` | `sandbox` | Anything else is refused |
| `MOCK_GATEWAY_SCENARIO` | `success` | `success`, `fail` or `stall` for the mock |
| `AGENT_STATE_FILE`, `MOCK_GATEWAY_FILE` | `.local/…` | Local state files |

## Running against the Stark Bank sandbox

The recorded runs used the SIMULATED mock because no Stark Bank credentials were available. To run the happy path on the real sandbox:

1. Create a sandbox account at [web.sandbox.starkbank.com](https://web.sandbox.starkbank.com) (free; Stark Bank may take a short time to approve sandbox access).
2. Generate an ECDSA secp256k1 key pair locally. Either:
   ```bash
   openssl ecparam -name secp256k1 -genkey -noout -out .local/stark-private.pem
   openssl ec -in .local/stark-private.pem -pubout -out .local/stark-public.pem
   ```
   or `node -e "const s=require('starkbank');const [priv,pub]=s.key.create('.local/stark');"`.
3. In the sandbox web banking: **Integrations → New Project**, paste the **public** key, and copy the **Project ID**.
4. Add sandbox balance if the dashboard asks for it (sandbox money only).
5. Run:
   ```bash
   export STARKBANK_PROJECT_ID=<project id>
   export STARKBANK_PRIVATE_KEY="$(cat .local/stark-private.pem)"
   GATEWAY=starkbank npm run demo:payment
   ```
   With Stark Bank the script issues a sandbox boleto (`POST /boleto`), registers its line on-chain, pays it with `BoletoPayment` and commits the SHA-256 of the payment PDF in `settle`. The evidence file then has `gateway.simulated: false`.

`npm run demo:failure` always uses the mock: the sandbox cannot be forced to fail or stall a payment.

Webhooks (optional): register a `boleto-payment` / `utility-payment` webhook pointing at your agent; verify each delivery with `StarkBankGateway.parseWebhook({content, signature})` (`Digital-Signature` header) and feed the result to `PayoutAgent.process`. Polling alone is enough for the demo.

## Running against the Asaas sandbox

The Asaas adapter (`agent/gateways/asaas.mjs`, `GATEWAY=asaas`) is the rail that was actually executed on 8 Dec 2026 (evidence: `evidence/settlement/asaas-payment-run.json`).

1. Create a sandbox account at [sandbox.asaas.com](https://sandbox.asaas.com) and generate a sandbox API key in **Integrações → Chaves de API**. The key is shown only at generation — store it immediately.
2. **Enable the withdrawal permission** on the key ("Permitir que esta chave execute operações de saque via API"). Without it, `POST /v3/bill` fails with 403 `insufficient_permission`.
3. Put the key in `.env` (git-ignored; the value starts with `$`, so keep it single-quoted):
   ```bash
   ASAAS_API_KEY='$aact_hmlg_…'
   ASAAS_ENVIRONMENT=sandbox
   ```
4. Run (the VM routes egress through a proxy, so Node needs the proxy flag):
   ```bash
   set -a; . ./.env; set +a
   NODE_OPTIONS=--use-env-proxy EVIDENCE_DIR=/tmp/asaas-evidence GATEWAY=asaas npm run demo:payment
   ```
   The script issues a sandbox boleto (`POST /payments` + `GET /payments/{id}/identificationField`), registers its line on-chain, pays it with `POST /v3/bill` and polls `GET /v3/bill/{id}`.

**Known sandbox limits (verified 8 Dec 2026, see `FRICTION.md` §13–16):**

- The sandbox does no real bank clearing: a bill payment stays `PENDING` and the docs say the final `FAILED` status after creation is expected there. The Asaas run therefore ends with outcome `gateway-pending`, not `settled` — it proves the real rail up to payment creation, and the settle path stays on the labelled mock.
- The account starts with R$ 0.00 balance. The adapter funds it automatically when `POST /bill` reports insufficient balance, by creating a fictitious charge and confirming it with the Sandbox Actions endpoint `POST /v3/sandbox/payment/{id}/confirm`. (`receiveInCash` does **not** credit the balance.)
- The adapter's preview uses `POST /v3/bill/simulate` (real rail data: beneficiary, amount, due date) with a local-validation fallback.

## Operating the agent

- **Run loop**: for each funded bill, `agent.process(id, doc)`. It is safe to call repeatedly: a settled bill returns `already-settled`, a payment in flight is reused, and a new gateway payment is only created after the gateway confirms there is none tagged for the bill.
- **On start**: call `agent.reconcile()` to confirm any transaction whose hash was saved but whose outcome was not observed.
- **Lock window**: default 120 ledgers (~10 min); the agent refuses to start a payment with fewer than `safetyLedgers` (6) left. Choose the window to exceed the rail's normal confirmation time.
- **Rail failure**: `retryOnFailure=false` (default) sends the bill to `Refunding`; `true` returns it to `Funded` for another attempt.
- **Stalled rail**: once the lock passes, anyone can call `expire_lock`. Do not create a new payment for that bill until the old one is confirmed failed; the agent enforces this.
- **Monitoring**: watch contract events (`Locked`, `Settled`, `PayoutFailed`, `LockExpiredEvent`) and the agent's XLM balance (its float).

## Incident runbook

| Symptom | Action |
|---|---|
| Payment `paid` on the rail but `settle` failed | Rerun `process`: it finds the paid payment and settles. If the lock already expired, call `expire_lock`, then `process` (relocks, settles with the same payment) |
| Rail `failed` after the lock expired | The bill is already back in `Funded` (`expire_lock`). The next `process` relocks and makes a fresh payment for the new attempt (failed payments are never reused), or the admin calls `cancel_bill` to refund supporters |
| Agent key compromised | The key can lock and settle any funded bill, so act fast: the admin calls `cancel_bill` on every `Funding`/`Funded` bill (supporters then refund), stop the agent, redeploy with a new agent key. Bills already `Locked` cannot be cancelled; wait for `expire_lock` and cancel them then |
| Wrong document registered | `cancel_bill` (admin) → supporters `refund`; register a new id |
