// MOCK GATEWAY — SIMULATED. No bank, no Stark Bank account and no Brazilian payment rail is
// contacted. It mirrors the Stark Bank adapter's interface and status lifecycle
// (created → processing → success | failed) so the on-chain flow can be exercised end to end.
// Every object it returns carries `simulated: true`, and every receipt says so in its body.
//
// Scenario per payment (set via `scenario` when paying, or MOCK_GATEWAY_SCENARIO):
//   success — settles on the 2nd status poll
//   fail    — fails on the 2nd status poll (e.g. "boleto rejected by the beneficiary bank")
//   stall   — stays "processing" forever (simulates a rail outage / timeout)
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseBoleto } from '../boleto.mjs';

export class MockGateway {
  constructor({ file = process.env.MOCK_GATEWAY_FILE || '.local/mock-gateway.json', scenario = process.env.MOCK_GATEWAY_SCENARIO || 'success' } = {}) {
    this.name = 'mock-gateway (SIMULATED)';
    this.simulated = true;
    this.file = path.resolve(file);
    this.defaultScenario = scenario;
  }

  #load() {
    return existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : { payments: {} };
  }
  #save(db) {
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file + '.tmp', JSON.stringify(db, null, 2));
    renameSync(this.file + '.tmp', this.file);
  }

  async preview(line) {
    const b = parseBoleto(line);
    if (!b.valid) throw Error('SIMULATED preview: invalid line — ' + b.errors.join(' '));
    return {
      type: b.kind === 'collection' ? 'utility-payment' : 'boleto-payment',
      beneficiaryName: 'Beneficiário fictício (SIMULATED)',
      beneficiaryTaxId: '00.000.000/0001-91',
      amountCents: b.amountCents,
      dueDate: b.dueDate || b.dueDateCandidate,
      status: 'active',
      simulated: true,
    };
  }

  /** Best payment carrying all `tags`: a paid one first, then one still in flight; failed ones are ignored. */
  async findPayment({ tags }) {
    const hits = Object.values(this.#load().payments).filter((p) => tags.every((t) => p.tags.includes(t))).map((p) => this.#view(p));
    return hits.find((p) => p.status === 'paid') || hits.find((p) => p.status === 'pending') || null;
  }

  /** SIMULATED rail recovery: change how a stalled payment will resolve on its next poll. */
  async resolve(id, scenario) {
    const db = this.#load();
    if (!db.payments[id]) throw Error('SIMULATED gateway: unknown payment ' + id);
    db.payments[id].scenario = scenario;
    this.#save(db);
  }

  async pay({ kind, line, amountCents, description, tags, scenario }) {
    const db = this.#load();
    const id = 'sim-' + randomUUID();
    db.payments[id] = {
      id, kind, line, amountCents, description, tags, scenario: scenario || this.defaultScenario,
      polls: 0, gatewayStatus: 'created', created: new Date().toISOString(),
    };
    this.#save(db);
    return this.#view(db.payments[id]);
  }

  async getPayment({ id }) {
    const db = this.#load();
    const p = db.payments[id];
    if (!p) throw Error('SIMULATED gateway: unknown payment ' + id);
    p.polls += 1;
    if (p.gatewayStatus === 'created') p.gatewayStatus = 'processing';
    else if (p.gatewayStatus === 'processing' && p.scenario === 'success') p.gatewayStatus = 'success';
    else if (p.gatewayStatus === 'processing' && p.scenario === 'fail') p.gatewayStatus = 'failed';
    p.updated = new Date().toISOString();
    this.#save(db);
    return this.#view(p);
  }

  async receipt({ id }) {
    const p = this.#load().payments[id];
    if (!p || p.gatewayStatus !== 'success') throw Error('SIMULATED gateway: no receipt for ' + id);
    const body = {
      simulated: true,
      notice: 'SIMULATED RECEIPT — no real boleto was paid. Produced by the mock gateway for a Stellar Testnet demo.',
      gateway: this.name, paymentId: p.id, kind: p.kind, line: p.line, amountCents: p.amountCents,
      paidAt: p.updated, tags: p.tags,
    };
    const bytes = Buffer.from(JSON.stringify(body, null, 2));
    return { mediaType: 'application/json', bytes, sha256: createHash('sha256').update(bytes).digest('hex'), simulated: true, body };
  }

  async parseWebhook({ content }) {
    const e = JSON.parse(content).event;
    return { subscription: e.subscription, logType: e.log.type, paymentId: e.log.payment.id, tags: e.log.payment.tags, status: map(e.log.type), simulated: true };
  }

  #view(p) {
    return {
      gateway: this.name, simulated: true, kind: p.kind, id: p.id, status: map(p.gatewayStatus),
      gatewayStatus: p.gatewayStatus, amountCents: p.amountCents, feeCents: 0, tags: p.tags, created: p.created,
    };
  }
}

const map = (s) => (s === 'success' ? 'paid' : s === 'failed' || s === 'canceled' ? 'failed' : 'pending');
