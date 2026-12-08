# Evidence · Stellar Testnet runs

Every hash below is a real Stellar Testnet transaction. The payment rail behind the mock runs was the **SIMULATED mock gateway** (no Stark Bank credentials were available on the build machine), and the bill documents are **synthetic** lines with valid FEBRABAN check digits. The XLM amounts are derived from BRL with a **fixed demo rate of R$ 2.00 per XLM**, not a market price. The Asaas run (§4) used the **real Asaas sandbox** instead of the mock: a real sandbox boleto was issued and a real bill payment was created; the payment never cleared because the Asaas sandbox does no real bank clearing.

| | |
|---|---|
| Settlement contract | [`CCBD2S6YFGLHUX623EFYXPZJJXXEZTCVQBIMHVZFCLUSM5BHT3VVJL36`](https://stellar.expert/explorer/testnet/contract/CCBD2S6YFGLHUX623EFYXPZJJXXEZTCVQBIMHVZFCLUSM5BHT3VVJL36) |
| Escrow asset | native XLM Stellar Asset Contract [`CDLZFC3S…GCYSC`](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |
| WASM hash | `a682707887a3091f6bba2def8d24e0660517f649ddc0b49d10ab0ea9871642a9` (matches the local build) |
| WASM upload tx | [`b7bfeb56…`](https://stellar.expert/explorer/testnet/tx/b7bfeb565fa8f75e6fdfb041fa8b395975751d979b8fae170f0a6fb44a6d0e0b) |
| Deploy tx (`ctg deploy`) | [`6fea9aa6…`](https://stellar.expert/explorer/testnet/tx/6fea9aa686c638636b369bcaa1bd487561db349d3b7ec5bc7505fc61c69238fa) |

Fees are in stroops (1 XLM = 10,000,000 stroops). "Preflight" is the RPC simulation's `minResourceFee + 100`; "charged" is the network's `fee_charged` read from the transaction result. A call rejected in preflight is never signed or sent, so it costs nothing.

## Files

| File | What it is |
|---|---|
| [`deployment.json`](deployment.json) | Deploy record: contract, WASM hash, upload and deploy txs, constructor read-back, tool versions, `ctg estimate deploy` vs charged fee |
| [`doctor.txt`](doctor.txt) | `ctg doctor --network testnet` output |
| [`estimates.txt`](estimates.txt), [`estimate-first-upload-run.txt`](estimate-first-upload-run.txt), [`upload-first-run.txt`](upload-first-run.txt) | Raw `ctg estimate deploy` and `stellar contract upload` output |
| [`payment-run.json`](payment-run.json) | Happy path (`npm run demo:payment`) |
| [`failure-run.json`](failure-run.json) | Failure and partial-state runs (`npm run demo:failure`) |
| [`asaas-payment-run.json`](asaas-payment-run.json) | Asaas sandbox run (`GATEWAY=asaas npm run demo:payment`, §4) — real rail, payment created, outcome `gateway-pending` |
| [`receipts/`](receipts) | Gateway receipts whose SHA-256 was committed on-chain by `settle` (SIMULATED receipts, labeled in their body) |

## 1. Happy path: register → fund → lock → pay → settle (bill 1966916161, electricity, R$ 187.40 → 93.7 XLM)

| Step | Method | Result | Tx | Preflight | Charged |
|---|---|---|---|---:|---:|
| register_bill 1966916161 (ctg invoke) | register_bill | SUCCESS | [`f394aa6785…`](https://stellar.expert/explorer/testnet/tx/f394aa6785d622145248b870d9fb8be312322456295e8cb56635785e5ed04d0d) | 1318465 | 1142778 |
| contribute 37.4800000 XLM (Ana, partial) | contribute | SUCCESS | [`980c99b639…`](https://stellar.expert/explorer/testnet/tx/980c99b6398f5276eb2e7e8b29768b40dcde9fac7cb2589da58b55a2c6403071) | 750736 | 649895 |
| contribute 56.2200001 XLM (Bruno, one stroop too much) | contribute | REJECTED_IN_SIMULATION | — (not sent) | — | 0 |
| contribute 56.2200000 XLM (Bruno, remaining) | contribute | SUCCESS | [`c5194b6041…`](https://stellar.expert/explorer/testnet/tx/c5194b60417886d8c0bb9e5d2fbaa2fad42c0fc0d76b52216cc0e90e4db37193) | 512288 | 442550 |
| lock_payout bill 1966916161 | lock_payout | SUCCESS | [`725251105a…`](https://stellar.expert/explorer/testnet/tx/725251105a250500c9fab1eb223e927abc33d0e3baa60695c3b348eacdd75903) | 8743 | 3878 |
| settle bill 1966916161 | settle | SUCCESS | [`0ee245a88d…`](https://stellar.expert/explorer/testnet/tx/0ee245a88d43fd7d279912d87c91b5fbed7e3f9a2a38a85b8c8702fb57895ad7) | 267876 | 229777 |

Balances (stroops): the contract held 937,000,000 after funding and 0 after `settle`; the agent's balance rose by 936,766,345 = 937,000,000 − 233,655 in fees for `lock_payout` and `settle`. The on-chain bill ends in `Settled` with `receipt_hash` `56dff054…5d8520`, the SHA-256 of [`receipts/bill-1966916161.json`](receipts/bill-1966916161.json).

## 2. Failure: the rail rejects the payment → refunds (bill 1966916412, water, R$ 89.32 → 44.66 XLM)

| Step | Method | Result | Tx | Preflight | Charged |
|---|---|---|---|---:|---:|
| register_bill 1966916412 (ctg invoke) | register_bill | SUCCESS | [`0a0862d864…`](https://stellar.expert/explorer/testnet/tx/0a0862d8649e5374a401d85d9ba30856747b8e919d1745a68ae7897e5b829e97) | 1318465 | 1142778 |
| contribute 13.3980000 XLM (Ana) | contribute | SUCCESS | [`e2de827d3c…`](https://stellar.expert/explorer/testnet/tx/e2de827d3c626147e2108061bb7604d8f79f3c9caa087c9d3750a51557e3bdbc) | 512288 | 442550 |
| contribute 31.2620000 XLM (Bruno) | contribute | SUCCESS | [`6cd0266291…`](https://stellar.expert/explorer/testnet/tx/6cd0266291209b34201524ba0db3983dae3776079ba7db324929dfb168476a02) | 512288 | 442550 |
| lock_payout bill 1966916412 | lock_payout | SUCCESS | [`20a004e636…`](https://stellar.expert/explorer/testnet/tx/20a004e636d80c4695ce4d06b02a2c070b90acc4a446a796cb25171d1f09f93e) | 8743 | 3878 |
| fail_payout bill 1966916412 | fail_payout | SUCCESS | [`f7b95ba33f…`](https://stellar.expert/explorer/testnet/tx/f7b95ba33fbfbbae8f2c540940904350e693e609a4bc9918f966d05358bdc6c4) | 8921 | 4043 |
| refund (Ana) | refund | SUCCESS | [`6d7e3a6eff…`](https://stellar.expert/explorer/testnet/tx/6d7e3a6eff2bf64e7f9f40f116c38b631afe7215388ff5acdf4c74207e8f6689) | 15098 | 10149 |
| refund again (Ana) — nothing left | refund | REJECTED_IN_SIMULATION | — (not sent) | — | 0 |
| refund (Bruno) — sent, not awaited | refund | SUCCESS | [`ef256521a9…`](https://stellar.expert/explorer/testnet/tx/ef256521a96a46b72b4243adc5c96789227c4684da3af12b4e40be1e2bb6e9a7) | 15098 | 10149 |

Bruno's refund was signed, its hash saved to the agent store and sent, then the script stopped waiting (an interrupted run). `agent.reconcile()` later confirmed it from the saved hash. Both supporters got their full principal back: each one's balance before contributing equals the balance after the refund plus the network fees they paid (452,699 stroops each), as recorded in `failure-run.json → scenarioA.supporters`.

## 3. Partial state: the rail stalls → lock expires → `expire_lock` → retry without paying twice (bill 1966916763, rent, R$ 950.00 → 475 XLM)

| Step | Method | Result | Tx | Preflight | Charged |
|---|---|---|---|---:|---:|
| register_bill 1966916763 (ctg invoke) | register_bill | SUCCESS | [`f17b9cac9b…`](https://stellar.expert/explorer/testnet/tx/f17b9cac9b8809858c6dd69e3578c4a5d6ae5296c70ade081c1741ecca442c3e) | 1318465 | 1142778 |
| contribute 142.5000000 XLM (Ana) | contribute | SUCCESS | [`11344a8186…`](https://stellar.expert/explorer/testnet/tx/11344a81869776317dbaa5a64fa9ae749256a60dbef5ae6c4c1463fb8f033bf3) | 512288 | 442550 |
| contribute 332.5000000 XLM (Bruno) | contribute | SUCCESS | [`e65ae1a844…`](https://stellar.expert/explorer/testnet/tx/e65ae1a84408faf8e150865df0ffbbefe63e081bbade1871ccd64602e232750a) | 512288 | 442550 |
| lock_payout bill 1966916763 | lock_payout | SUCCESS | [`0b73787a61…`](https://stellar.expert/explorer/testnet/tx/0b73787a61e5da5c06d68f45410b0f603d1828ad50c701c31f8bd421925c88ac) | 8743 | 3878 |
| settle after the lock window (agent) | settle | REJECTED_IN_SIMULATION | — (not sent) | — | 0 |
| expire_lock (called by Bruno, a supporter) | expire_lock | SUCCESS | [`0cec3b552b…`](https://stellar.expert/explorer/testnet/tx/0cec3b552b601b1ebd69030a458cc6938da373bed125ff988a6e065c3ecfac8f) | 8455 | 3600 |
| lock_payout bill 1966916763 | lock_payout | SUCCESS | [`3561be539e…`](https://stellar.expert/explorer/testnet/tx/3561be539ecbeaaf21e80eaac9bc61ff59cd4520ea5dec1832a05bb68b21a22d) | 8743 | 3878 |
| settle bill 1966916763 | settle | SUCCESS | [`36830eb9b3…`](https://stellar.expert/explorer/testnet/tx/36830eb9b3347a4d8fa5a55b1a50cf69486800d0cede25424c023f83d51afc05) | 267875 | 229776 |

The agent locked with an 8-ledger window; the simulated rail stayed in `processing`. Once the ledger passed `lock_expires`, `settle` was refused in preflight with `LockExpired` (error 8), and Bruno, a supporter with no special role, called `expire_lock` to return the bill to `Funded`. The rail then confirmed the original payment (simulated recovery); on attempt 2 the agent reused that same gateway payment (`gatewayPaymentsCreated: 1`) and settled.

## 4. Asaas sandbox run: real rail, payment created, outcome `gateway-pending` (bill 1967359121, electricity, R$ 187.40 → 93.7 XLM)

Run 8 Dec 2026 with `GATEWAY=asaas` (`agent/gateways/asaas.mjs`, key `vila-estelar-bill-settlement`, sandbox only). The script issued a real sandbox boleto (`pay_0_u8dipz6d0py1v2`, bank 461, line `46191110000000000000014674821013116640000018740`), registered it on-chain, funded it, locked it, and created a real Asaas bill payment (`6f453fbe-5101-4583-bdb7-65b5f1e046aa`, R$ 187.40, tag `vila-ccbd2s6y-1967359121`). The payment stayed `PENDING` through 60 polls over 5 minutes, so the agent stopped with outcome `gateway-pending` and the bill stayed `Locked` (status 2) with 93.7 XLM in escrow.

This is the Asaas sandbox behaving as documented, not a failure of the agent: the sandbox does no real bank clearing, and the Asaas docs say the final `FAILED` status after creation is expected there. The run proves the real rail end-to-end up to payment creation (preview via `POST /v3/bill/simulate`, payment via `POST /v3/bill`, lookup via `GET /v3/bill`, sandbox balance funded via `POST /v3/sandbox/payment/{id}/confirm`). The settle ("pagou → libera") path is therefore still demonstrated by the mock runs (§1, §3) with the `[SIMULATED]` label; the Asaas run is the evidence that the same agent code drives a real rail. Full details in [`asaas-payment-run.json`](asaas-payment-run.json).

| Step | Method | Result | Tx | Preflight | Charged |
|---|---|---|---|---:|---:|
| register_bill 1967359121 (ctg invoke) | register_bill | SUCCESS | [`806e68002c…`](https://stellar.expert/explorer/testnet/tx/806e68002c2b6983f0b7c64a089d6465006255499d21a98b420b44e48316930e) | 1382428 | 1198398 |
| contribute 37.4800000 XLM (Ana, partial) | contribute | SUCCESS | [`9ccb90f678…`](https://stellar.expert/explorer/testnet/tx/9ccb90f6785688597a85915be46462c81ded10e54ea4cce8adcedc8a15310d66) | 536507 | 463610 |
| contribute 56.2200001 XLM (Bruno, one stroop too much) | contribute | REJECTED_IN_SIMULATION | — (not sent) | — | 0 |
| contribute 56.2200000 XLM (Bruno, remaining) | contribute | SUCCESS | [`fd03336f0a…`](https://stellar.expert/explorer/testnet/tx/fd03336f0a3f575a805cda0d51e4a1ca0ddc5117680386039d03b67ac4d7e755) | 536507 | 463610 |
| lock_payout bill 1967359121 | lock_payout | SUCCESS | [`01abc0f2fe…`](https://stellar.expert/explorer/testnet/tx/01abc0f2fe8b3aaf47ba7063bf92f7a6f751cba39aa83a67f1ba0f2f12603a5f) | 8743 | 3878 |
| Asaas bill payment `6f453fbe…` | POST /v3/bill | created, PENDING | — (off-chain) | — | — |

Note: the bill's lock expires at ledger 6142818; after that, `expire_lock` can return it to `Funded`. The Asaas payment itself was still `PENDING` when last checked (8 Dec 2026, ~40 min after an earlier rail-test payment was created).
