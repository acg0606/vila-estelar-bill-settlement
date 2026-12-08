// Small durable JSON store for the payout agent: per-bill gateway payments (idempotency) and
// transaction hashes saved before submission (crash/timeout reconciliation).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export class AgentStore {
  constructor(file = process.env.AGENT_STATE_FILE || '.local/agent-state.json') {
    this.file = path.resolve(file);
    this.db = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : { bills: {}, pending: {} };
  }
  #flush() {
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file + '.tmp', JSON.stringify(this.db, null, 2));
    renameSync(this.file + '.tmp', this.file);
  }
  bill(key) {
    this.db.bills[key] ||= { payments: {} };
    return this.db.bills[key];
  }
  recordPayment(key, attempt, payment) {
    this.bill(key).payments[attempt] = { ...this.bill(key).payments[attempt], ...payment, updatedAt: new Date().toISOString() };
    this.#flush();
  }
  paidPayment(key) {
    return Object.entries(this.bill(key).payments).find(([, p]) => p.status === 'paid') || null;
  }
  addPending(p) {
    this.db.pending[p.hash] = { ...p, savedAt: new Date().toISOString() };
    this.#flush();
  }
  resolvePending(hash, outcome) {
    if (this.db.pending[hash]) {
      delete this.db.pending[hash];
      this.db.resolved ||= {};
      this.db.resolved[hash] = outcome.status;
      this.#flush();
    }
  }
  pendingFor(method) {
    return Object.values(this.db.pending).filter((p) => !method || p.method === method);
  }
}
