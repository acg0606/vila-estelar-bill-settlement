# Risk

What can go wrong, who carries it, and what the current design does about it. "Mitigated" means enforced by code in this repo; "Open" means a known gap for production.

## Funds and custody

| Risk | Who bears it | Mitigation | Status |
|---|---|---|---|
| Escrow released without the bill being paid | Supporters | Only the agent can `settle`, only inside an active lock, and only with a receipt hash that is recorded on-chain and publicly checkable against the gateway receipt | Mitigated on-chain; receipt authenticity relies on the agent (see trust) |
| Funds stuck if the agent disappears | Supporters | `expire_lock` is callable by anyone after the window; `cancel_bill` (admin) moves to `Refunding`; each supporter can always `refund` their own share | Mitigated |
| Admin steals escrow | Supporters | No function sends escrow to an arbitrary address; the admin can only register and cancel | Mitigated |
| Agent key theft | Agent / supporters | The agent address is fixed at deploy. Whoever holds its key can lock any `Funded` bill and settle it with a fake receipt, taking that escrow. The fake receipt hash would be visible on-chain, but the funds would be gone | **Open**: production should use a multisig/HSM agent and an oracle- or gateway-signed receipt |
| Over-contribution / rounding | Supporters | `contribute` rejects amounts above what remains (`ExceedsRemaining`) | Mitigated |
| Double refund | Contract | Share zeroed on refund; second call fails `NothingToRefund` | Mitigated |

## Payment rail

| Risk | Mitigation | Status |
|---|---|---|
| Paying the same bill twice | Per-bill gateway tags; local store per attempt; gateway query before every new payment; a pending or paid payment is always reused | Mitigated (tested offline and on testnet with the mock) |
| Rail outage / slow confirmation | Lock window + `expire_lock`; agent will not start a payment near lock expiry | Mitigated |
| Paid on the rail, lock expired before `settle` | Agent relocks and settles with the same payment; meanwhile the agent carries the BRL it fronted | Mitigated, but the agent is exposed if the admin cancels in between |
| Wrong line / tampered document | `doc_hash` binds the document to the bill; agent checks hash, check digits and amount before paying; Stark Bank `payment-preview` shows the beneficiary before paying | Mitigated |
| Fraudulent bill (real line, wrong beneficiary) | Upstream vote + preview of beneficiary name and tax id | **Open**: needs human review or a beneficiary allow-list |
| Late payment / fines | Due date is decoded and stored on-chain | **Open**: no on-chain deadline enforcement |

## Price and asset

| Risk | Detail | Status |
|---|---|---|
| XLM/BRL movement between funding and payment | The goal is set in XLM at a **fixed demo rate** (R$ 2.00/XLM). If XLM falls, the escrow may no longer cover the BRL bill and the agent absorbs the gap | **Open**: quote the rate at registration (oracle) with a buffer, or escrow a BRL stablecoin through `SETTLEMENT_ASSET` |
| Agent float | The agent pays BRL first and is reimbursed in XLM | **Open**: size the float, convert on settle via an anchor |

## Compliance and privacy (Brazil)

- Paying third-party bills for others is a regulated activity; a production operator would run through a licensed institution (Stark Bank is one) and do KYC on the agent and payers. Supporters donating to a household may also have tax implications.
- **LGPD**: bill lines and receipts can identify a household. Only a SHA-256 commitment is put on-chain; the document itself stays off-chain. Do not publish real bills in evidence. The samples here are synthetic.
- No real funds were used: Stellar Testnet and the Stark Bank sandbox only.

## Operational

| Risk | Mitigation |
|---|---|
| Agent crash after sending a transaction | Hash saved before sending, `reconcile()` on start (demonstrated) |
| Ledger entry expiry (TTL) | TTL extended on every access; long-idle bills need an `extend` job before expiry |
| Secrets in logs | Keys live in the Stellar CLI keystore and env vars; scripts never print them; `.env*` and `.local/` are git-ignored |
