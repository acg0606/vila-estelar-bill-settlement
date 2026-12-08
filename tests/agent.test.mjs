// Offline tests for the payout agent: an in-memory chain that enforces the contract's state
// machine, plus the SIMULATED mock gateway. No network access.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { scValToNative } from '@stellar/stellar-sdk';
import { MockGateway } from '../agent/gateways/mock.mjs';
import { PayoutAgent, docHash } from '../agent/payout-agent.mjs';
import { SAMPLE_BILLS } from '../agent/samples.mjs';
import { AgentStore } from '../agent/store.mjs';

const plain = (v) => scValToNative(v);

class FakeChain {
  constructor() { this.contractId = 'CFAKE000TEST'; this.ledger = 100; this.bills = {}; this.calls = []; }
  register(id, doc, status = 'Funded') {
    this.bills[id] = { status, attempts: 0, lock_expires: 0, brl_cents: String(doc.brlCents), doc_hash: docHash(doc).toString('hex'), funded: '1', goal: '1' };
  }
  async bill(id) { return { ...this.bills[id] }; }
  async latestLedger() { return this.ledger; }
  async invoke(_kp, method, args) {
    this.calls.push(method);
    const id = Number(plain(args[0]));
    const b = this.bills[id];
    if (method === 'lock_payout') { b.status = 'Locked'; b.attempts += 1; b.lock_expires = this.ledger + 50; }
    if (method === 'settle') b.status = 'Settled';
    if (method === 'fail_payout') b.status = plain(args[2]) ? 'Funded' : 'Refunding';
    return { status: 'SUCCESS', submitted: true, hash: method + this.calls.length };
  }
}

function setup(lockWindow = 50) {
  const dir = mkdtempSync(path.join(tmpdir(), 'vila-agent-'));
  const chain = new FakeChain();
  const gateway = new MockGateway({ file: path.join(dir, 'gw.json') });
  const store = new AgentStore(path.join(dir, 'state.json'));
  const agent = new PayoutAgent({ chain, gateway, store, keypair: null, lockWindow, pollDelayMs: 1, pollLimit: 3 });
  return { chain, gateway, store, agent };
}
const [electricity, water] = SAMPLE_BILLS;

test('happy path: lock → simulated payment → settle with the receipt hash', async () => {
  const { chain, agent } = setup();
  chain.register(1, electricity);
  const r = await agent.process(1, electricity);
  assert.equal(r.outcome, 'settled');
  assert.deepEqual(chain.calls, ['lock_payout', 'settle']);
  assert.equal(r.receipt.simulated, true);
  assert.match(r.receipt.sha256, /^[0-9a-f]{64}$/);
});

test('refuses a document that does not match the on-chain doc_hash', async () => {
  const { chain, agent } = setup();
  chain.register(2, electricity);
  await assert.rejects(agent.process(2, { ...electricity, label: 'tampered' }), /doc_hash/);
  await assert.rejects(agent.process(2, water), /doc_hash|amount/);
  assert.deepEqual(chain.calls, []);
});

test('gateway failure without retry moves the bill to Refunding', async () => {
  const { chain, agent } = setup();
  chain.register(3, water);
  const r = await agent.process(3, water, { scenario: 'fail' });
  assert.equal(r.outcome, 'failed-refund');
  assert.equal(chain.bills[3].status, 'Refunding');
});

test('stalled rail: after the lock is re-acquired the in-flight payment is reused, never paid twice', async () => {
  const { chain, gateway, agent, store } = setup();
  chain.register(4, electricity);
  const first = await agent.process(4, electricity, { scenario: 'stall' });
  assert.equal(first.outcome, 'gateway-pending');
  chain.bills[4].status = 'Funded'; // expire_lock
  await gateway.resolve(first.payment.id, 'success');
  const second = await agent.process(4, electricity);
  assert.equal(second.outcome, 'settled');
  assert.equal(chain.bills[4].attempts, 2);
  assert.equal(Object.keys(store.bill(agent.key(4)).payments).length, 1);
  assert.equal(second.payment.id, first.payment.id);
});

test('lost local state: the gateway tag lookup finds the existing payment', async () => {
  const { chain, gateway, agent } = setup();
  chain.register(5, electricity);
  const first = await agent.process(5, electricity, { scenario: 'stall' });
  chain.bills[5].status = 'Funded';
  await gateway.resolve(first.payment.id, 'success');
  const fresh = new PayoutAgent({ ...agent, store: new AgentStore(path.join(mkdtempSync(path.join(tmpdir(), 'vila-lost-')), 's.json')) });
  const r = await fresh.process(5, electricity);
  assert.equal(r.outcome, 'settled');
  assert.equal(r.payment.id, first.payment.id);
});

test('does not start a payment when the lock window is too short', async () => {
  const { chain, agent } = setup(2);
  agent.safetyLedgers = 6;
  chain.register(6, electricity);
  chain.invoke = async function (_k, method, args) { this.calls.push(method); const b = this.bills[6]; b.status = 'Locked'; b.attempts++; b.lock_expires = this.ledger + 2; return { status: 'SUCCESS' }; };
  const r = await agent.process(6, electricity);
  assert.equal(r.outcome, 'lock-too-short');
});
