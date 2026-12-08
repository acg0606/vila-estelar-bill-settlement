// Asaas adapter (REAL integration code, sandbox only).
//
// Auth: one API key per environment, sent in the `access_token` header (Asaas does NOT use
// `Authorization: Bearer`). Sandbox keys start with `$aact_hmlg_`; production keys start with
// `$aact_prod_`. This adapter refuses production outright: the base URL is pinned to the
// sandbox host, any other ASAAS_ENVIRONMENT value throws, and a `$aact_prod_` key is rejected.
// Docs: https://docs.asaas.com (Authentication; Bill Payment; Testing bill payment).
//   POST /v3/bill                       → pay a boleto by digitable line (identificationField)
//   GET  /v3/bill/{id}                  → status: PENDING | BANK_PROCESSING | PAID | FAILED |
//                                          CANCELLED | REFUNDED | AWAITING_CHECKOUT_RISK_ANALYSIS_REQUEST
//   GET  /v3/bill?limit=&offset=        → list bill payments (find by externalReference)
//   POST /v3/customers                  → fictitious sandbox customer (for sandbox boletos)
//   POST /v3/payments                   → BOLETO charge (the sandbox boleto this agent then pays)
//   GET  /v3/payments/{id}/identificationField → digitable line of a sandbox charge
//   POST /v3/payments/{id}/receiveInCash → NOT used: it registers the receipt but does NOT
//                                          credit the balance (per the Asaas docs)
//   POST /v3/sandbox/payment/{id}/confirm → sandbox-only: confirm a charge, credits balance
//   GET  /v3/finance/balance           → sandbox account balance
//
// The agent calls this adapter the same way it calls the mock/Stark Bank ones (see
// scripts/settlement/lib.mjs): preview → findPayment → pay → getPayment (poll) → receipt.
// Unlike the mock, nothing here is simulated: a PAID bill in the sandbox is a real Asaas
// sandbox operation (no financial institution is contacted and no real money moves, per the
// Asaas sandbox docs). The `simulated` flag is therefore false on everything returned.
//
// Sandbox balance: paying a bill debits the Asaas account. If POST /bill refuses for lack of
// balance, the adapter funds the account once with a fictitious sandbox charge received in
// cash and retries the payment once (see #ensureSandboxBalance).
import { createHash, randomUUID } from 'node:crypto';
import { parseBoleto } from '../boleto.mjs';

const SANDBOX_BASE = 'https://api-sandbox.asaas.com/v3';
const USER_AGENT = process.env.ASAAS_USER_AGENT || 'vila-estelar-bill-settlement/1.0';
// Fictitious, checksum-valid CPF used only for the sandbox customer that issues test boletos.
// It belongs to nobody; Asaas sandbox validates the CPF format.
const SANDBOX_CUSTOMER_CPF = '11144477735';
const SANDBOX_CUSTOMER_REF = 'vila-estelar-sandbox-customer';

export function normalizeStatus(status) {
  if (status === 'PAID') return 'paid';
  if (status === 'FAILED' || status === 'CANCELLED' || status === 'REFUNDED') return 'failed';
  return 'pending'; // PENDING, BANK_PROCESSING, AWAITING_CHECKOUT_RISK_ANALYSIS_REQUEST
}

/** True only for a genuine lack of sandbox balance — not for permission errors such as
 *  `insufficient_permission` (a key without withdrawal permission), which must surface. */
function isInsufficientBalance(e) {
  return /insufficient_balance|saldo insuficiente|insufficient funds/i.test(e.message || '');
}

export class AsaasGateway {
  constructor({ apiKey = process.env.ASAAS_API_KEY, environment = process.env.ASAAS_ENVIRONMENT || 'sandbox',
    fetchImpl = globalThis.fetch } = {}) {
    if (environment !== 'sandbox') throw Error(`Asaas: only the sandbox is allowed (ASAAS_ENVIRONMENT=${environment}). Production is forbidden for this demo.`);
    if (!apiKey) throw Error('Asaas credentials missing: set ASAAS_API_KEY to a sandbox key ($aact_hmlg_…). See docs/settlement/operations.md.');
    if (!String(apiKey).startsWith('$aact_hmlg_')) throw Error('Asaas: refusing a non-sandbox API key. Sandbox keys start with $aact_hmlg_; production keys ($aact_prod_) are forbidden here.');
    this.name = 'asaas-sandbox';
    this.simulated = false;
    this.apiKey = apiKey;
    this.base = SANDBOX_BASE;
    this.fetch = fetchImpl;
  }

  async #req(method, path, body) {
    const r = await this.fetch(this.base + path, {
      method,
      headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT, access_token: this.apiKey },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* keep raw text in the error below */ }
    if (!r.ok) {
      const first = data?.errors?.[0];
      throw Error(`Asaas ${method} ${path} → HTTP ${r.status}${first ? `: ${first.code || ''} ${first.description || ''}`.trim() : ''}${text && !data ? `: ${text.slice(0, 200)}` : ''}`);
    }
    return data;
  }

  /** Preview through the rail: POST /v3/bill/simulate returns the boleto's data (beneficiary,
   *  amount, due date) without creating a financial operation. If the rail rejects the line,
   *  fall back to the local validator so the agent still gets amount/due date and pay() can
   *  surface the rail's rejection. */
  async preview(line) {
    const b = parseBoleto(line);
    if (!b.valid) throw Error('Asaas preview: invalid line — ' + b.errors.join(' '));
    let sim = null;
    try {
      sim = await this.#req('POST', '/bill/simulate', { identificationField: String(line).replace(/\D/g, '') });
    } catch { /* rail preview unavailable — local validation below */ }
    const info = sim?.bankSlipInfo;
    return {
      type: b.kind === 'collection' ? 'utility-payment' : 'boleto-payment',
      beneficiaryName: info?.beneficiaryName ?? null,
      beneficiaryTaxId: info?.beneficiaryCpfCnpj ?? null,
      amountCents: info?.value !== undefined ? Math.round(Number(info.value) * 100) : b.amountCents,
      dueDate: info?.dueDate || b.dueDate || b.dueDateCandidate,
      status: 'active',
      simulated: false,
    };
  }

  /** Idempotency: best bill payment already created with this bill's externalReference. */
  async findPayment({ tags }) {
    const ref = (tags || [])[0];
    if (!ref) return null;
    const found = [];
    for (let offset = 0; offset < 200; offset += 100) {
      const page = await this.#req('GET', `/bill?limit=100&offset=${offset}`);
      for (const b of page.data || []) if (b.externalReference === ref) found.push(this.#view(b));
      if (!page.hasMore) break;
    }
    return found.find((p) => p.status === 'paid') || found.find((p) => p.status === 'pending') || null;
  }

  async pay({ line, amountCents, description, tags }) {
    const body = {
      identificationField: String(line).replace(/\D/g, ''),
      description: description || 'Vila Estelar bill payment',
      externalReference: (tags || [])[0] || undefined,
    };
    try {
      const created = await this.#req('POST', '/bill', body);
      return this.#view(created);
    } catch (e) {
      if (isInsufficientBalance(e)) {
        await this.#ensureSandboxBalance(amountCents);
        try {
          return this.#view(await this.#req('POST', '/bill', body));
        } catch (retryError) {
          throw Error(`Asaas bill payment failed after funding the sandbox balance: ${retryError.message} (first attempt: ${e.message})`);
        }
      }
      throw e;
    }
  }

  async getPayment({ id }) {
    return this.#view(await this.#req('GET', `/bill/${id}`));
  }

  /** Receipt for a paid bill: the Asaas receipt URL when it serves bytes, otherwise the
   *  canonical JSON of the paid bill object. Its SHA-256 is what goes on-chain at settle. */
  async receipt({ id }) {
    const bill = await this.#req('GET', `/bill/${id}`);
    if (bill.status !== 'PAID') throw Error(`Asaas: no receipt for bill ${id} (status ${bill.status})`);
    let bytes = null;
    let mediaType = 'application/json';
    if (bill.transactionReceiptUrl) {
      try {
        const r = await this.fetch(bill.transactionReceiptUrl);
        if (r.ok) {
          bytes = Buffer.from(await r.arrayBuffer());
          mediaType = r.headers.get('content-type') || 'text/html';
        }
      } catch { /* fall through to the JSON receipt below */ }
    }
    if (!bytes) {
      bytes = Buffer.from(JSON.stringify({ object: 'bill', id: bill.id, status: bill.status, value: bill.value, identificationField: bill.identificationField, dueDate: bill.dueDate, paymentDate: bill.paymentDate, fee: bill.fee, externalReference: bill.externalReference, transactionReceiptUrl: bill.transactionReceiptUrl || null }, null, 2));
    }
    return { mediaType, bytes, sha256: createHash('sha256').update(bytes).digest('hex'), simulated: false, body: bill };
  }

  /** Decode an Asaas bill-payment webhook delivery. Asaas authenticates webhooks with the
   *  authToken configured on the webhook, sent in the `asaas-access-token` header; pass it as
   *  `signature` and it is compared against ASAAS_WEBHOOK_TOKEN when that is configured. */
  async parseWebhook({ content, signature }) {
    const expected = process.env.ASAAS_WEBHOOK_TOKEN;
    if (expected && signature && signature !== expected) throw Error('Asaas webhook: auth token mismatch.');
    const event = JSON.parse(content);
    const bill = event.bill || event.payment || event;
    return {
      subscription: 'bill',
      logType: event.event || event.type || null,
      paymentId: bill.id,
      tags: bill.externalReference ? [bill.externalReference] : [],
      status: normalizeStatus(bill.status),
    };
  }

  /** SANDBOX ONLY: issue a boleto charge in the sandbox so the demo has a line the sandbox
   *  will accept for payment (Asaas testing guide: use only boletos created in the sandbox). */
  async issueSandboxBoleto({ amountCents, name, due, description }) {
    const customer = await this.#sandboxCustomer(name);
    const charge = await this.#req('POST', '/payments', {
      customer: customer.id,
      billingType: 'BOLETO',
      value: amountCents / 100,
      dueDate: due,
      description: description || 'Vila Estelar sandbox boleto',
      externalReference: `vila-estelar-boleto-${randomUUID()}`,
    });
    const field = await this.#req('GET', `/payments/${charge.id}/identificationField`);
    const line = String(field.identificationField || '').replace(/\D/g, '');
    const parsed = parseBoleto(line);
    if (!parsed.valid) throw Error('Asaas sandbox boleto line failed local validation: ' + parsed.errors.join(' '));
    return { id: charge.id, line, barCode: field.barCode || null, amountCents: parsed.amountCents, due: parsed.dueDate || due };
  }

  async #sandboxCustomer(name) {
    const listed = await this.#req('GET', `/customers?externalReference=${encodeURIComponent(SANDBOX_CUSTOMER_REF)}`);
    if (listed.data?.[0]) return listed.data[0];
    return this.#req('POST', '/customers', {
      name: name || 'Família Vila Estelar (sandbox)',
      cpfCnpj: SANDBOX_CUSTOMER_CPF,
      email: 'vila-estelar-sandbox@example.com',
      externalReference: SANDBOX_CUSTOMER_REF,
    });
  }

  /** Sandbox-only funding: confirm a fictitious charge, which credits the sandbox balance
   *  (POST /v3/sandbox/payment/{id}/confirm — a Sandbox Actions endpoint, not available in
   *  production). NOTE: receiveInCash does NOT credit the balance — the Asaas docs say it
   *  only registers the receipt — so it is not used here. */
  async #ensureSandboxBalance(amountCents) {
    const balance = await this.#req('GET', '/finance/balance');
    const haveCents = Math.round(Number(balance?.balance || 0) * 100);
    if (haveCents >= amountCents) return;
    const needBrl = ((amountCents - haveCents) / 100 + 1).toFixed(2);
    const customer = await this.#sandboxCustomer();
    const charge = await this.#req('POST', '/payments', {
      customer: customer.id,
      billingType: 'BOLETO',
      value: Number(needBrl),
      dueDate: new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10),
      description: 'Vila Estelar sandbox funding (fictitious)',
      externalReference: `vila-estelar-funding-${randomUUID()}`,
    });
    await this.#req('POST', `/sandbox/payment/${charge.id}/confirm`);
  }

  #view(b) {
    return {
      gateway: this.name,
      simulated: false,
      kind: 'bill',
      id: b.id,
      status: normalizeStatus(b.status),
      gatewayStatus: b.status,
      amountCents: b.value !== undefined && b.value !== null ? Math.round(Number(b.value) * 100) : null,
      feeCents: b.fee !== undefined && b.fee !== null ? Math.round(Number(b.fee) * 100) : null,
      tags: b.externalReference ? [b.externalReference] : [],
      created: b.dateCreated || null,
    };
  }
}
