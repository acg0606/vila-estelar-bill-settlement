// Off-chain payout agent: Funded bill → lock_payout → pay the boleto on the gateway → settle with
// the receipt hash ("paid → released"), or fail_payout when the rail rejects the payment.
//
// Safety rules:
//   1. The document being paid must hash to the bill's on-chain `doc_hash`, and its amount must
//      equal the on-chain `brl_cents`. Otherwise the agent refuses to pay.
//   2. Idempotency per bill: a gateway payment is tagged `vila-<contract>-<bill>` + `attempt-<n>`,
//      stored locally before polling, and looked up on the gateway before any new payment. A bill
//      that was already paid off-chain is never paid twice; the agent only (re)tries `settle`.
//   3. The agent pays only while the on-chain lock has at least `safetyLedgers` left, and never
//      settles an expired lock (the contract enforces this too).
//   4. Transaction hashes are persisted before submission and reconciled on the next run.
import { createHash } from 'node:crypto';
import { parseBoleto } from './boleto.mjs';
import { arg } from './chain.mjs';

/** Canonical bill document; its SHA-256 is the on-chain `doc_hash`. */
export function canonicalDocument({ line, kind, brlCents, dueDate, label }) {
  const digits = String(line).replace(/\D/g, '');
  return JSON.stringify({ v: 1, line: digits, kind, brlCents, dueDate: dueDate || null, label });
}
export const docHash = (doc) => createHash('sha256').update(canonicalDocument(doc)).digest();

export class PayoutAgent {
  constructor({ chain, gateway, keypair, store, lockWindow = 120, safetyLedgers = 6, pollLimit = 6,
    pollDelayMs = 1500, retryOnFailure = false, log = () => {} }) {
    Object.assign(this, { chain, gateway, keypair, store, lockWindow, safetyLedgers, pollLimit, pollDelayMs, retryOnFailure, log });
    this.transactions = [];
  }

  key(id) {
    return `vila-${this.chain.contractId.slice(0, 8).toLowerCase()}-${id}`;
  }

  async #tx(method, args, label) {
    const r = await this.chain.invoke(this.keypair, method, args, { label });
    if (r.submitted) this.store.resolvePending(r.hash, r);
    this.transactions.push(r);
    this.log(`  ${label}: ${r.status}${r.hash ? ' ' + r.explorerUrl : ''}${r.contractError ? ' (' + r.contractError.name + ')' : ''}`);
    return r;
  }

  /** Reconcile transactions that were sent but never confirmed (crash, RPC timeout). */
  async reconcile() {
    const out = [];
    for (const p of this.store.pendingFor()) {
      const r = await this.chain.confirm(p, 3);
      if (r.status !== 'PENDING') this.store.resolvePending(p.hash, r);
      out.push(r);
      this.log(`  reconciled ${p.label} ${p.hash.slice(0, 12)}… → ${r.status}`);
    }
    return out;
  }

  /** Check the off-chain document against the on-chain commitment. */
  verifyDocument(bill, doc) {
    const parsed = parseBoleto(doc.line);
    if (!parsed.valid) throw Error('Refusing to pay: invalid digitable line — ' + parsed.errors.join(' '));
    if (docHash(doc).toString('hex') !== bill.doc_hash) throw Error('Refusing to pay: document does not match the on-chain doc_hash.');
    if (String(parsed.amountCents) !== String(bill.brl_cents) || String(doc.brlCents) !== String(bill.brl_cents))
      throw Error(`Refusing to pay: line amount ${parsed.amountCents} ≠ registered ${bill.brl_cents} centavos.`);
    return parsed;
  }

  /**
   * Drive one bill as far as possible. Returns { outcome, bill, payment?, receipt? }.
   * outcome ∈ settled | already-settled | refunding | not-funded | gateway-pending | lock-too-short | failed-retry | failed-refund
   */
  async process(id, doc, { scenario } = {}) {
    let bill = await this.chain.bill(id);
    const parsed = this.verifyDocument(bill, doc);
    const key = this.key(id);
    if (bill.status === 'Settled') return { outcome: 'already-settled', bill };
    if (bill.status === 'Refunding') return { outcome: 'refunding', bill };
    if (bill.status === 'Funding') return { outcome: 'not-funded', bill };

    if (bill.status === 'Funded') {
      const r = await this.#tx('lock_payout', [arg.u32(id), arg.u32(this.lockWindow)], `lock_payout bill ${id}`);
      if (r.status !== 'SUCCESS') return { outcome: 'lock-failed', bill, tx: r };
      bill = await this.chain.bill(id);
    }
    if (bill.status !== 'Locked') return { outcome: 'unexpected-status', bill };

    const attempt = bill.attempts;
    const tags = [key, `${key}-attempt-${attempt}`];
    const ledger = await this.chain.latestLedger();
    const payments = this.store.bill(key).payments;
    // Never pay a bill twice: prefer a payment that already succeeded, then one still in flight
    // from an earlier attempt (e.g. its lock expired while the rail was down), then this attempt's.
    const paid = Object.entries(payments).find(([, p]) => p.status === 'paid');
    const inFlight = Object.entries(payments).find(([, p]) => p.status === 'pending');
    let [usedAttempt, current] = paid || inFlight || [attempt, payments[attempt]];

    if (!current) {
      if (ledger + this.safetyLedgers > bill.lock_expires) {
        this.log(`  lock window too short (ledger ${ledger}, expires ${bill.lock_expires}); not paying`);
        return { outcome: 'lock-too-short', bill };
      }
      // Idempotency across lost local state: ask the gateway for any payment tagged for this bill.
      const existing = await this.gateway.findPayment({ kind: parsed.kind, tags: [key] });
      const preview = await this.gateway.preview(doc.line);
      const payment = existing || await this.gateway.pay({
        kind: parsed.kind, line: parsed.line, amountCents: parsed.amountCents,
        beneficiaryTaxId: preview.beneficiaryTaxId,
        description: `Vila Estelar bill ${id} attempt ${attempt}`, tags, scenario,
      });
      this.log(`  gateway ${existing ? 'found existing' : 'created'} payment ${payment.id} (${payment.gatewayStatus})${payment.simulated ? ' [SIMULATED]' : ''}`);
      this.store.recordPayment(key, attempt, { id: payment.id, kind: parsed.kind, status: payment.status, gatewayStatus: payment.gatewayStatus, preview, simulated: payment.simulated });
      current = this.store.bill(key).payments[attempt];
      usedAttempt = attempt;
    } else if (usedAttempt !== attempt) {
      this.log(`  reusing gateway payment ${current.id} from attempt ${usedAttempt} (${current.status}); no new payment created`);
    }

    // Poll the rail (a webhook handler would call the same transition).
    let payment = { status: current.status, id: current.id, gatewayStatus: current.gatewayStatus };
    for (let i = 0; payment.status === 'pending' && i < this.pollLimit; i++) {
      await new Promise((r) => setTimeout(r, this.pollDelayMs));
      payment = await this.gateway.getPayment({ kind: current.kind, id: current.id });
      this.store.recordPayment(key, usedAttempt, { status: payment.status, gatewayStatus: payment.gatewayStatus });
      this.log(`  gateway status ${payment.gatewayStatus}${payment.simulated ? ' [SIMULATED]' : ''}`);
    }

    if (payment.status === 'paid') {
      const receipt = await this.gateway.receipt({ kind: current.kind, id: current.id });
      const r = await this.#tx('settle', [arg.u32(id), arg.bytes(Buffer.from(receipt.sha256, 'hex')), arg.string(current.id)], `settle bill ${id}`);
      return { outcome: r.status === 'SUCCESS' ? 'settled' : 'settle-failed', bill: await this.chain.bill(id), payment, receipt, tx: r };
    }
    if (payment.status === 'failed') {
      const retry = this.retryOnFailure;
      const r = await this.#tx('fail_payout', [arg.u32(id), arg.symbol('gw_failed'), arg.bool(retry)], `fail_payout bill ${id}`);
      return { outcome: retry ? 'failed-retry' : 'failed-refund', bill: await this.chain.bill(id), payment, tx: r };
    }
    return { outcome: 'gateway-pending', bill, payment };
  }
}
