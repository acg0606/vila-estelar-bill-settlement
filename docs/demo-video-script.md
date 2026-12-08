# Demo video script (≤ 3 min)

Recording rules: terminal font large, testnet only. **Never show** `stellar keys secret`, `~/.config/stellar`, `.env`, `STARKBANK_PRIVATE_KEY` or the Stark Bank dashboard's key page. Every on-screen gateway step from the mock must keep its `[SIMULATED]` tag visible.

| Time | Screen | Narration |
|---|---|---|
| 0:00–0:15 | README top + architecture diagram | "Vila Estelar lets a community fund a household's real bills. The vote and the funding already exist upstream. This step makes sure the money is only released when the bill is actually paid, and goes back to supporters when it isn't." |
| 0:15–0:35 | `npm run boleto` on the electricity sample | "Bills come as Brazilian payment lines. We validate check digits, amount and due date, including the 2025 due-date factor reset, then commit a SHA-256 of the document on-chain." |
| 0:35–1:20 | `npm run demo:payment` | "The admin registers the bill with Caatinga. Ana and Bruno fund it in XLM through the native asset contract. One stroop too much is rejected before anything is sent. At the goal the bill is Funded. The payout agent locks it, pays on the rail (here a simulated gateway, clearly labeled), and settles with the receipt hash. The escrow moves to the agent that fronted the reais." |
| 1:20–1:40 | stellar.expert: the settle tx, then `ctg read settlement.bill` | "Every step is a real testnet transaction. The bill now shows Settled, the receipt hash and the gateway reference." |
| 1:40–2:20 | `npm run demo:failure` part A | "If the rail rejects the payment, the agent marks it failed and the bill goes to Refunding. Each supporter takes back exactly their share; a second refund is refused. Bruno's refund is sent while the script 'crashes'; on restart the agent reconciles it from the saved hash." |
| 2:20–2:50 | part B | "If the rail stalls, the lock expires: settling is refused, and any supporter can unlock the bill. When the rail recovers, the agent relocks and reuses the same payment, so the bill is never paid twice." |
| 2:50–3:00 | README "Real vs simulated" table + docs/settlement/costs.md | "Contract, escrow, fees and agent logic are real on testnet; the rail, the receipts, the bill documents and the R$ 2.00 rate are simulated. Settling a bill costs about 0.23 XLM in network fees." |
