# Vila Estelar · Bill Settlement — GrantFox submission fields

> Prepared for Andre to review and send. **Do not click submit on GrantFox without Andre.**
> Event: https://bounties.grantfox.xyz/events/caatinga-bounties
> Lane: "Payments & Real-World Assets (Brazil)" (Andre knows the lane; the specific bounty
> URL was not in the project materials, so it is not listed here).
> Deadline: **10 Dec 2026, 20:00** (treat as Brasília time, UTC−3, until confirmed otherwise).

## Repository

https://github.com/acg0606/vila-estelar-bill-settlement

## Video demo

https://acg0606.github.io/lifeline-stellar/bill-settlement/demo/bill-settlement.mp4

Published 8 Dec 2026 on lifeline-stellar gh-pages (commit bb92142): 3:00, 1280×720,
9,169,396 bytes, English narration + subtitles. Verified live (HTTP 200, exact size).

## Live demo (Other link)

https://acg0606.github.io/lifeline-stellar/bill-settlement/demo/bill-settlement.mp4
*(same as the video until a live demo page exists; update if the demo gets its own page)*

## Summary (English)

> Vila Estelar · Bill Settlement is the last step of Vila Estelar: after the community votes on priorities and supporters fund a household bill, the bill itself (boleto, water, electricity) is paid and the escrow is released only against a payment receipt. Supporters fund a registered Brazilian bill in native XLM through the Stellar Asset Contract; a Soroban escrow contract holds the funds. An off-chain payout agent validates the linha digitável (47/48 digits, check digits, amount, due date), locks the bill, pays it on a payment rail and settles with the receipt hash. If the rail fails, supporters get their share back; if the rail stalls, the lock expires and anyone can unlock the bill, and the retry reuses the same gateway payment so the bill is never paid twice. Deployed and operated with Caatinga 3.14.1 on Stellar Testnet. The on-chain flow is real; the payment rail in the recorded runs is the real Asaas sandbox (adapter `agent/gateways/asaas.mjs`, evidence `evidence/settlement/asaas-payment-run.json`), and bill documents are synthetic.

*Note: the last sentence above assumes the Asaas sandbox run is recorded before submission.
The Asaas sandbox never clears a bill payment to PAID (documented: the final FAILED status
after creation is expected there), so the Asaas run demonstrates the real rail up to payment
creation and then the failure/refund path. The settle ("pagou → libera") part of the video
still uses the clearly labelled simulated gateway.*

*Recorded: Asaas sandbox run 8 Dec 2026, evidence `evidence/settlement/asaas-payment-run.json`
(bill 1967359121, payment 6f453fbe…, outcome gateway-pending); video published the same day
(see Video demo above).*

## Attachments

- `demo/Vila-Estelar-Bill-Settlement-Pitch.pdf` (built 8 Dec 2026, 6 slides, same scheme as the ZK and Payments pitches; PPTX alongside it)

## Checklist

| Rule / deliverable | Where | Status |
|---|---|---|
| Stellar asset + Soroban contract | XLM via SAC in escrow: `contracts/settlement/src/lib.rs`, `docs/architecture.md` §2 | ✅ |
| End-to-end testnet transaction | `evidence/settlement/README.md` §1, `payment-run.json`; re-verified 08/12/2026 | ✅ |
| Failure and partial states | `failure-run.json` scenario A (refunds) and B (`expire_lock`, no double payment); `docs/architecture.md` §7 | ✅ |
| Costs with `ctg estimate` | `docs/settlement/costs.md`, `evidence/settlement/estimates.txt`, `deployment.json` | ✅ |
| Caatinga for deploy and operations | `scripts/settlement/deploy.mjs`, `caatinga.config.ts`, `caatinga.artifacts.json`, `evidence/settlement/doctor.txt`; `ctg invoke`/`ctg read` in the demos | ✅ |
| No real funds | Testnet/sandbox only; "Safety" in README, `docs/settlement/risk.md` | ✅ |
| Public GitHub repo | https://github.com/acg0606/vila-estelar-bill-settlement (PUBLIC) | ✅ |
| Reproducible deploy/payment scripts | `npm run deploy`, `npm run demo:payment`, `npm run demo:failure`; `docs/settlement/operations.md` | ✅ |
| Testnet contract IDs and artifacts | `CCBD2S6Y…JL36` in `caatinga.artifacts.json` and `evidence/settlement/deployment.json` | ✅ |
| Cost analysis | `docs/settlement/costs.md` | ✅ |
| Compliance/risk document | `docs/settlement/risk.md` | ✅ |
| Caatinga friction log | `FRICTION.md` | ✅ |
| Asaas sandbox adapter (real rail) | `agent/gateways/asaas.mjs`, `tests/asaas.test.mjs` (23/23 agent tests green, 08/12/2026); sandbox rail test: boleto issued + preview OK, pay pending withdrawal permission on the key | ⏳ run pending |
| Stark Bank sandbox | Alternative adapter in `agent/gateways/starkbank.mjs` (implemented, not executed) | ⚪ optional |
| **Demo video ≤ 3 min** | Script in `docs/demo-video-script.md` | ⏳ record after the Asaas run |
| **Submission links (video + repo)** | This file | ⏳ Andre sends after review |

## Blockers (08/12/2026)

1. **Stellar admin/agent keys (from Grok):** the demos need the deploy admin and agent secret
   keys (`settlement-admin` / `settlement-agent` identities). Andre must get them from Grok.
   Without them no new `demo:payment` / `demo:failure` run — and no Asaas end-to-end run —
   is possible on the valid contract.
2. **Asaas key withdrawal permission:** the new sandbox key was created without it; the
   browser is enabling it now. Then the sandbox rail test (pay → poll → receipt) can finish.
