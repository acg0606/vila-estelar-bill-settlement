// Stark Bank adapter (REAL integration code, sandbox by default).
//
// Auth: Stark Bank signs every request with an ECDSA secp256k1 key. You create a Project in the
// sandbox web banking (https://web.sandbox.starkbank.com), upload its public key and keep the
// private key. The SDK reads STARKBANK_PROJECT_ID + STARKBANK_PRIVATE_KEY (PEM).
//
// Endpoints used through the official `starkbank` SDK (sandbox base https://sandbox.api.starkbank.com/v2):
//   POST /payment-preview        PaymentPreview.create  → beneficiary, amount, due date, status
//   POST /boleto-payment         BoletoPayment.create   → pay a bank boleto by line (47 digits)
//   POST /utility-payment        UtilityPayment.create  → pay a utility/collection slip (48 digits)
//   GET  /boleto-payment?tags=   query by tags          → idempotency check before paying
//   GET  /boleto-payment/:id     get                    → status: created|processing|success|failed|canceled
//   GET  /boleto-payment/:id/pdf pdf                    → payment receipt; its SHA-256 goes on-chain
//   Webhook "boleto-payment" / "utility-payment" events, verified with Event.parse + Digital-Signature.
//   POST /boleto (sandbox only, demo) → issue a sandbox boleto whose line this agent then pays.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const starkbank = require('starkbank');

const TERMINAL_OK = new Set(['success']);
const TERMINAL_FAIL = new Set(['failed', 'canceled']);

export function normalizeStatus(status) {
  if (TERMINAL_OK.has(status)) return 'paid';
  if (TERMINAL_FAIL.has(status)) return 'failed';
  return 'pending'; // created, processing
}

export class StarkBankGateway {
  constructor({ projectId = process.env.STARKBANK_PROJECT_ID, privateKey = process.env.STARKBANK_PRIVATE_KEY,
    environment = process.env.STARKBANK_ENVIRONMENT || 'sandbox' } = {}) {
    if (!projectId || !privateKey) {
      throw Error('Stark Bank credentials missing: set STARKBANK_PROJECT_ID and STARKBANK_PRIVATE_KEY (PEM). See docs/settlement/operations.md.');
    }
    if (environment !== 'sandbox') throw Error('This demo only runs against the Stark Bank sandbox.');
    this.name = 'starkbank-sandbox';
    this.simulated = false;
    this.user = new starkbank.Project({ environment, id: projectId, privateKey: privateKey.replace(/\\n/g, '\n') });
  }

  #resource(kind) {
    return kind === 'collection' ? starkbank.utilityPayment : starkbank.boletoPayment;
  }

  /** Beneficiary and amount as registered on the interbank system. */
  async preview(line) {
    const [p] = await starkbank.paymentPreview.create([new starkbank.PaymentPreview({ id: line })], { user: this.user });
    const pay = p.payment || {};
    return {
      type: p.type,
      beneficiaryName: pay.name || null,
      beneficiaryTaxId: pay.taxId || null,
      amountCents: pay.amount ?? null,
      dueDate: pay.due ? String(pay.due).slice(0, 10) : null,
      status: pay.status || null,
      simulated: false,
    };
  }

  /** Idempotency: best payment already created with these tags (paid first, then in flight). */
  async findPayment({ kind, tags }) {
    const found = [];
    for await (const p of await this.#resource(kind).query({ tags, limit: 20, user: this.user })) found.push(this.#view(kind, p));
    return found.find((p) => p.status === 'paid') || found.find((p) => p.status === 'pending') || null;
  }

  async pay({ kind, line, amountCents, beneficiaryTaxId, description, tags }) {
    const common = { line, description, tags };
    const payment = kind === 'collection'
      ? new starkbank.UtilityPayment(common)
      : new starkbank.BoletoPayment({ ...common, taxId: beneficiaryTaxId, amount: amountCents });
    const [created] = await this.#resource(kind).create([payment], { user: this.user });
    return this.#view(kind, created);
  }

  async getPayment({ kind, id }) {
    return this.#view(kind, await this.#resource(kind).get(id, { user: this.user }));
  }

  /** Receipt document for a successful payment; its SHA-256 is committed on-chain. */
  async receipt({ kind, id }) {
    const pdf = await this.#resource(kind).pdf(id, { user: this.user });
    const bytes = Buffer.from(pdf);
    return { mediaType: 'application/pdf', bytes, sha256: createHash('sha256').update(bytes).digest('hex'), simulated: false };
  }

  /** Verify and decode a webhook delivery (raw body + Digital-Signature header). */
  async parseWebhook({ content, signature }) {
    const event = await starkbank.event.parse({ content, signature, user: this.user });
    const log = event.log || {};
    const payment = log.payment || {};
    return {
      subscription: event.subscription, // 'boleto-payment' | 'utility-payment'
      logType: log.type,                // created | processing | success | failed | canceled
      paymentId: payment.id,
      tags: payment.tags || [],
      status: normalizeStatus(payment.status || log.type),
    };
  }

  /** SANDBOX ONLY: issue a boleto so the demo has a line the sandbox will accept for payment. */
  async issueSandboxBoleto({ amountCents, name, taxId, due, description }) {
    const [b] = await starkbank.boleto.create([new starkbank.Boleto({
      amount: amountCents, name, taxId, due,
      streetLine1: 'Rua das Flores, 100', streetLine2: 'Casa', district: 'Vila Estelar',
      city: 'São Paulo', stateCode: 'SP', zipCode: '01000-000',
      descriptions: [{ text: description, amount: amountCents }],
    })], { user: this.user });
    return { id: b.id, line: b.line, barCode: b.barCode, amountCents: b.amount, due: String(b.due).slice(0, 10) };
  }

  #view(kind, p) {
    return {
      gateway: this.name,
      simulated: false,
      kind,
      id: p.id,
      status: normalizeStatus(p.status),
      gatewayStatus: p.status,
      amountCents: p.amount ?? null,
      feeCents: p.fee ?? null,
      tags: p.tags || [],
      created: p.created ? String(p.created) : null,
    };
  }
}
