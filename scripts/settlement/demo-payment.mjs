// Happy path on Stellar Testnet:
// register (ctg invoke) → partial contribution → overpayment rejected in preflight → remaining
// contribution → Funded → agent lock_payout → gateway pays the bill → settle with receipt hash.
import { arg } from '../../agent/chain.mjs';
import { PayoutAgent } from '../../agent/payout-agent.mjs';
import { DEMO_BRL_PER_XLM, balances, gateway, log, setup, writeEvidence, xlm } from './lib.mjs';
import { billDocument, caatingaRead, newBillId, registerWithCaatinga, saveReceipt, step } from './run-common.mjs';

const { addresses, keys, store, chain } = setup();
const gw = await gateway();
log(`Contract ${chain.contractId} · gateway: ${gw.name}${gw.simulated ? ' — SIMULATED rail, on-chain steps are real' : ''}`);
const id = newBillId(1);
const doc = await billDocument('electricity', gw);
const before = await balances(chain, addresses);
const txs = [];

log(`\nBill ${id}: ${doc.label}`);
const reg = await registerWithCaatinga(chain, id, doc);
txs.push(reg);
const goal = BigInt(reg.goalStroops);
const first = (goal * 40n) / 100n;
const rest = goal - first;

log('\nSupporters fund the escrow');
txs.push(await step(chain, keys.ana, 'contribute', [arg.address(addresses.ana), arg.u32(id), arg.i128(first)], `contribute ${xlm(first)} XLM (Ana, partial)`));
const partial = await chain.bill(id);
log(`  bill status ${partial.status}: ${xlm(partial.funded)} of ${xlm(partial.goal)} XLM held in escrow`);
txs.push(await step(chain, keys.bruno, 'contribute', [arg.address(addresses.bruno), arg.u32(id), arg.i128(rest + 1n)], `contribute ${xlm(rest + 1n)} XLM (Bruno, one stroop too much)`));
txs.push(await step(chain, keys.bruno, 'contribute', [arg.address(addresses.bruno), arg.u32(id), arg.i128(rest)], `contribute ${xlm(rest)} XLM (Bruno, remaining)`));
const funded = await chain.bill(id);
log(`  bill status ${funded.status}: ${xlm(funded.funded)} XLM held`);
const midBalances = await balances(chain, addresses);

log('\nPayout agent');
const agent = new PayoutAgent({ chain, gateway: gw, keypair: keys.agent, store, log, lockWindow: 360, pollDelayMs: gw.simulated ? 1200 : 5000, pollLimit: gw.simulated ? 6 : 60 });
const result = await agent.process(id, doc, { scenario: 'success' });
txs.push(...agent.transactions);
log(`  outcome: ${result.outcome}`);
const receiptFile = result.receipt ? saveReceipt(id, result.receipt) : null;
const after = await balances(chain, addresses);
log('\n$ ctg read settlement.bill --id ' + id + '\n' + caatingaRead(id));

const file = writeEvidence('payment-run.json', {
  scenario: 'happy path: partial funding → funded → lock → gateway payment → settle',
  createdAt: new Date().toISOString(),
  network: 'testnet',
  contractId: chain.contractId,
  gateway: { name: gw.name, simulated: gw.simulated },
  conversion: { assumption: 'fixed demo rate, not a market price', brlPerXlm: DEMO_BRL_PER_XLM },
  bill: { id, document: { ...doc, line: doc.line }, onChainFinal: result.bill },
  gatewayPayment: result.payment || null,
  receipt: result.receipt ? { file: receiptFile, sha256: result.receipt.sha256, mediaType: result.receipt.mediaType, simulated: result.receipt.simulated } : null,
  outcome: result.outcome,
  balancesStroops: { before, funded: midBalances, after },
  transactions: txs,
});
log(`\nEvidence: ${file}`);
if (result.outcome !== 'settled') process.exitCode = 1;
