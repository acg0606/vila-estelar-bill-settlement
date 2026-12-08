// Failure and partial-state runs on Stellar Testnet (all on-chain steps are real transactions):
//   A. The rail rejects the payment → fail_payout(retry=false) → Refunding → each supporter
//      withdraws. Bruno's refund is submitted without waiting (an interrupted run) and is
//      reconciled afterwards from its saved hash.
//   B. The rail stalls → the lock window passes → settle is refused (LockExpired) → a supporter
//      calls expire_lock → the agent locks again, REUSES the in-flight gateway payment (no second
//      payment) and settles once the rail confirms it.
import { arg } from '../../agent/chain.mjs';
import { PayoutAgent } from '../../agent/payout-agent.mjs';
import { DEMO_BRL_PER_XLM, balances, gateway, log, setup, writeEvidence, xlm } from './lib.mjs';
import { billDocument, caatingaRead, newBillId, registerWithCaatinga, saveReceipt, step } from './run-common.mjs';

const { addresses, keys, store, chain } = setup();
const gw = await gateway();
if (!gw.simulated) {
  log('Note: failure scenarios drive the rail into failed/stalled states, which the Stark Bank sandbox cannot be forced into. Using the SIMULATED mock gateway for these runs.');
}
const { MockGateway } = await import('../../agent/gateways/mock.mjs');
const mock = gw.simulated ? gw : new MockGateway();
log(`Contract ${chain.contractId} · gateway: ${mock.name} — SIMULATED rail, on-chain steps are real`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function fund(id, goal) {
  const a = (goal * 30n) / 100n;
  return [
    await step(chain, keys.ana, 'contribute', [arg.address(addresses.ana), arg.u32(id), arg.i128(a)], `contribute ${xlm(a)} XLM (Ana)`),
    await step(chain, keys.bruno, 'contribute', [arg.address(addresses.bruno), arg.u32(id), arg.i128(goal - a)], `contribute ${xlm(goal - a)} XLM (Bruno)`),
  ];
}
const feesPaidBy = (txs, address) => txs.filter((t) => t.source === address && t.feeChargedStroops).reduce((s, t) => s + BigInt(t.feeChargedStroops), 0n);

// ── A. Gateway failure → refunds ─────────────────────────────────────────────────────────────
log('\nA. Rail rejects the payment → refunds');
const idA = newBillId(2);
const docA = await billDocument('water', mock);
const beforeA = await balances(chain, addresses);
const txA = [];
txA.push(await registerWithCaatinga(chain, idA, docA));
const goalA = BigInt(txA[0].goalStroops);
txA.push(...await fund(idA, goalA));
const agentA = new PayoutAgent({ chain, gateway: mock, keypair: keys.agent, store, log, lockWindow: 360, pollDelayMs: 1200, retryOnFailure: false });
const resA = await agentA.process(idA, docA, { scenario: 'fail' });
txA.push(...agentA.transactions);
log(`  outcome: ${resA.outcome}; bill status ${resA.bill.status}`);
txA.push(await step(chain, keys.ana, 'refund', [arg.address(addresses.ana), arg.u32(idA)], 'refund (Ana)'));
txA.push(await step(chain, keys.ana, 'refund', [arg.address(addresses.ana), arg.u32(idA)], 'refund again (Ana) — nothing left'));
// Interrupted submission: sign + send, then stop waiting (as if the process crashed).
const sentOnly = await chain.invoke(keys.bruno, 'refund', [arg.address(addresses.bruno), arg.u32(idA)], { label: 'refund (Bruno) — sent, not awaited', confirmAttempts: 0 });
log(`  refund (Bruno) — sent, not awaited: ${sentOnly.status} ${sentOnly.hash}`);
log(`  pending hashes saved before submission: ${store.pendingFor('refund').length}`);
await wait(6000);
const reconciled = await agentA.reconcile();
const bruno = reconciled.find((r) => r.hash === sentOnly.hash);
txA.push({ ...bruno, rpcEstimateStroops: sentOnly.rpcEstimateStroops, reconciledFrom: 'PENDING' });
const finalA = await chain.bill(idA);
const afterA = await balances(chain, addresses);
const restored = Object.fromEntries(['ana', 'bruno'].map((k) => {
  const fees = feesPaidBy(txA, addresses[k]);
  return [k, { beforeStroops: beforeA[k], afterStroops: afterA[k], networkFeesStroops: fees.toString(), principalFullyReturned: BigInt(beforeA[k]) - BigInt(afterA[k]) === fees }];
}));
log(`  bill ${idA}: ${finalA.status}, ${xlm(finalA.funded)} XLM left in escrow`);
log(`  principal fully returned: Ana ${restored.ana.principalFullyReturned}, Bruno ${restored.bruno.principalFullyReturned}`);

// ── B. Stalled rail → lock expiry → retry without double payment ────────────────────────────
log('\nB. Rail stalls → lock expires → expire_lock → retry reuses the same gateway payment');
const idB = newBillId(3);
const docB = await billDocument('rent', mock);
const beforeB = await balances(chain, addresses);
const txB = [];
txB.push(await registerWithCaatinga(chain, idB, docB));
txB.push(...await fund(idB, BigInt(txB[0].goalStroops)));
const agentB = new PayoutAgent({ chain, gateway: mock, keypair: keys.agent, store, log, lockWindow: 8, safetyLedgers: 3, pollDelayMs: 1500, pollLimit: 4 });
const first = await agentB.process(idB, docB, { scenario: 'stall' });
log(`  outcome: ${first.outcome}; lock expires after ledger ${first.bill.lock_expires}`);
while ((await chain.latestLedger()) <= first.bill.lock_expires) await wait(2500);
log(`  ledger ${await chain.latestLedger()} > ${first.bill.lock_expires}: the lock window has passed`);
const late = await chain.invoke(keys.agent, 'settle', [arg.u32(idB), arg.bytes(Buffer.alloc(32, 7)), arg.string('late-settle-attempt')], { label: 'settle after the lock window (agent)' });
log(`  settle after the lock window: ${late.status} → ${late.contractError?.name}`);
txB.push(...agentB.transactions, late);
txB.push(await step(chain, keys.bruno, 'expire_lock', [arg.u32(idB)], 'expire_lock (called by Bruno, a supporter)'));
const afterExpiry = await chain.bill(idB);
log(`  bill status after expiry: ${afterExpiry.status}; escrow still ${xlm(afterExpiry.funded)} XLM`);
await mock.resolve(first.payment.id, 'success'); // SIMULATED: the rail recovers and confirms the original payment
log(`  [SIMULATED] rail recovered; original payment ${first.payment.id} will confirm`);
const agentB2 = new PayoutAgent({ chain, gateway: mock, keypair: keys.agent, store, log, lockWindow: 360, pollDelayMs: 1200 });
const second = await agentB2.process(idB, docB);
txB.push(...agentB2.transactions);
log(`  outcome: ${second.outcome}; attempts ${second.bill.attempts}; gateway_ref ${second.bill.gateway_ref}`);
const receiptFile = second.receipt ? saveReceipt(idB, second.receipt) : null;
const afterB = await balances(chain, addresses);
const gatewayPayments = Object.values(store.bill(agentB.key(idB)).payments);
log('\n$ ctg read settlement.bill --id ' + idB + '\n' + caatingaRead(idB));

const file = writeEvidence('failure-run.json', {
  createdAt: new Date().toISOString(),
  network: 'testnet',
  contractId: chain.contractId,
  gateway: { name: mock.name, simulated: true },
  conversion: { assumption: 'fixed demo rate, not a market price', brlPerXlm: DEMO_BRL_PER_XLM },
  scenarioA: {
    title: 'gateway failure → fail_payout(retry=false) → Refunding → refunds (one reconciled from a pending hash)',
    bill: { id: idA, document: docA, onChainFinal: finalA },
    gatewayPayment: resA.payment, outcome: resA.outcome,
    balancesStroops: { before: beforeA, after: afterA }, supporters: restored,
    transactions: txA,
  },
  scenarioB: {
    title: 'stalled gateway → lock expiry → settle refused → expire_lock → retry reuses the in-flight payment → settle',
    bill: { id: idB, document: docB, onChainFinal: second.bill },
    firstOutcome: first.outcome, secondOutcome: second.outcome,
    gatewayPaymentsCreated: gatewayPayments.length, gatewayPayments,
    receipt: second.receipt ? { file: receiptFile, sha256: second.receipt.sha256, simulated: true } : null,
    balancesStroops: { before: beforeB, after: afterB },
    transactions: txB,
  },
});
log(`\nEvidence: ${file}`);
if (resA.outcome !== 'failed-refund' || !restored.ana.principalFullyReturned || !restored.bruno.principalFullyReturned
  || late.contractError?.name !== 'LockExpired' || second.outcome !== 'settled' || gatewayPayments.length !== 1) process.exitCode = 1;
