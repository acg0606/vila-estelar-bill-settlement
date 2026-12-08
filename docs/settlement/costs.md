# Costs

All figures are **measured** on Stellar Testnet on 2026-12-07 (America/Sao_Paulo) with the contract `CCBD2S6YFGLHUX623EFYXPZJJXXEZTCVQBIMHVZFCLUSM5BHT3VVJL36`. Units are stroops (1 XLM = 10,000,000 stroops). Testnet XLM has no value; mainnet fees follow the same resource model but depend on the network's fee settings and congestion at the time.

- **Preflight** = Soroban RPC simulation `minResourceFee` + 100 stroops inclusion. This is what the agent declares before signing.
- **Charged** = the network's `fee_charged` from the transaction result (`rpc.inspectChargedFees`). The difference is refunded by the network.
- **Rent** = the part of the charged fee that pays for storing new or larger ledger entries (included in Charged).

Raw data: `evidence/settlement/*.json` (`transactions[].feeBreakdown`).

## One-time: upload and deploy

| Step | Source of number | Stroops | XLM |
|---|---|---:|---:|
| WASM upload (`stellar contract upload`) | charged, tx `b7bfeb56…` | 19,257,813 | 1.926 |
| Deploy, `ctg estimate deploy settlement` (this run) | Caatinga estimate | 1,026,143 | 0.103 |
| Deploy, `ctg deploy settlement` | charged, tx `6fea9aa6…` | 888,620 | 0.089 |
| Difference (estimate − charged) | | 137,523 | |

An earlier `ctg estimate deploy` run on the same WASM, recorded in `evidence/settlement/estimate-first-upload-run.txt`, quoted **263,036,697** stroops (26.3 XLM), about 300× the eventual deploy fee. `ctg estimate deploy` also fails until the WASM is uploaded. Both are written up in [FRICTION.md](../../FRICTION.md).

## Per call

| Method | Signer | Preflight | Charged | of which rent | Notes |
|---|---|---:|---:|---:|---|
| `register_bill` | admin (via `ctg invoke`) | 1,318,465 | 1,142,778 | 1,138,392 | Creates the persistent `Bill` entry |
| `contribute` (first ever into the contract) | supporter | 750,736 | 649,895 | 639,183 | Also creates the contract's XLM balance entry in the SAC |
| `contribute` | supporter | 512,288 | 442,550 | 431,832 | Creates the supporter's `Share` entry |
| `lock_payout` | agent | 8,743 | 3,878 | 0 | |
| `settle` | agent | 267,876 | 229,777 | 220,800 | Stores receipt hash and gateway reference, transfers escrow |
| `fail_payout` | agent | 8,921 | 4,043 | 0 | |
| `expire_lock` | anyone | 8,455 | 3,600 | 0 | |
| `refund` | supporter | 15,098 | 10,149 | 0 | |
| any call rejected in preflight | — | — | **0** | — | Never signed or sent (e.g. `ExceedsRemaining`, `NothingToRefund`, `LockExpired`) |

Preflight overestimated by 10–15% on calls that write new entries and by about 2× on small state changes; the agent always declares the preflight value and the network refunds the rest.

## Per bill (two supporters)

| Path | Calls | Total charged | Paid by |
|---|---|---:|---|
| Paid and settled | register, 2× contribute, lock, settle | **2,261,533** (0.226 XLM) | admin 1,142,778 · each supporter 442,550 · agent 233,655 |
| Rail fails, supporters refunded | register, 2× contribute, lock, fail, 2× refund | 2,056,097 (0.206 XLM) | each supporter's fees: 452,699; principal returned in full |
| Rail stalls, lock expires, then settles | register, 2× contribute, 2× lock, expire, settle | 2,269,011 (0.227 XLM) | |

At the **fixed demo rate** of R$ 2.00 per XLM (not a market price), the settled path is about R$ 0.45 of network fees per bill. About half of it is the one-off rent for the bill entry, which grows with the TTL the contract requests, not with the bill amount.

## Off-chain costs not measured here

- **Payment rail**: Stark Bank charges a per-payment fee for boleto and utility payments, set in the contract with Stark Bank. The adapter records `fee` from each payment object so it can be reported once sandbox runs exist; the mock reports none.
- **Agent float**: the agent pays BRL first and is reimbursed in XLM on `settle`, so it needs working capital for the bills in flight and carries XLM/BRL rate exposure between pay and settle (see [risk.md](risk.md)).
- **Hosting**: a single Node process polling Soroban RPC and the gateway (or receiving webhooks).
