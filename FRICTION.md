# Friction log · Caatinga 3.14.1 + Stellar CLI 28 + stellar-sdk 17

Things that slowed the build down, in the order they came up, with what we did about each.

1. **Scaffold pins a caret range.** `ctg init --minimal` wrote `"@caatinga/cli": "^3.14.1"`. For reproducible evidence we pinned both packages to exactly `3.14.1`.
2. **`ctg doctor` minimum SDK is lower than what works.** Doctor's version matrix says `@stellar/stellar-sdk >= 13`, but with SDK 14 our setup was reported as blocked; it needed ≥ 16.0.1. We moved to 17.5.0.
3. **`ctg estimate deploy` fails before the WASM is uploaded.** The estimate simulates contract creation from an installed WASM hash, so it errors on a fresh build. Workaround: `stellar contract upload` first (the upstream recovery project does the same), then estimate, then `ctg deploy`.
4. **Estimate variance.** One `ctg estimate deploy` run quoted 263,036,697 stroops; after the upload the next run quoted 1,026,143; the deploy was charged 888,620. The large figure looks like it priced the WASM install too, but the output does not say what is included. An itemised estimate (install vs create, rent vs compute) would help.
5. **`ctg invoke` does not print the transaction hash.** It prints the return value only, so the evidence scripts recover the hash from Horizon (the source account's newest `invoke_host_function` operation for that contract and function). A `--json` output with hash, ledger and fee would remove this step.
6. **Contract errors surface as numbers.** Preflight failures show `Error(Contract, #5)`; mapping to `ExceedsRemaining` is done by hand in `agent/chain.mjs`. Caatinga could read the contract spec's error enum and print names.
7. **No estimate for invocations.** `ctg estimate` covers deploy only; per-call costs came from RPC simulation in our own code.
8. **Bindings are skipped without a frontend.** `ctg deploy` and `ctg doctor` report bindings as skipped/unknown unless `frontend.bindingsOutput` is configured, even for a Node consumer. We call the contract through `@stellar/stellar-sdk` directly.
9. **Artifact `gitCommit` is missing before the first commit.** The first deploy in a fresh repo records no commit; deploy after committing if the artifact must point at source.
10. **SDK 17 result parsing changed.** `getTransaction(...).resultXdr.feeCharged()` is gone; `rpc.inspectChargedFees(response)` returns charged, refunded and rent and is what we use. `Transaction.hash()` returns a `Uint8Array`, so `.toString('hex')` silently yields a comma list; wrap it in `Buffer.from(...)`.
11. **Stark Bank sandbox needs its own boletos.** Payments only settle for lines the sandbox knows, and there is no way to produce a sandbox utility (48-digit) slip, so the Stark path issues a sandbox boleto first and utility slips run on the mock.
12. **Due-date factor reset.** FEBRABAN restarted the boleto due-date factor at 1000 on 2025-02-22. Several open-source parsers still compute dates from 1997-10-07 only; ours picks the candidate date closest to today.
