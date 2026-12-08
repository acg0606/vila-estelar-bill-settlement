// Offline tests for the Asaas sandbox adapter: every HTTP call is a mocked fetch.
// No network access, no real key (a fake $aact_hmlg_ key is used throughout).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { AsaasGateway, normalizeStatus } from '../agent/gateways/asaas.mjs';
import { SAMPLE_BILLS } from '../agent/samples.mjs';

const KEY = '$aact_hmlg_testkey0000000000000000000000000000';
const [electricity] = SAMPLE_BILLS;

function mockFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers || {} });
    const path = String(url).replace('https://api-sandbox.asaas.com/v3', '');
    const key = `${init.method || 'GET'} ${path.split('?')[0]}`;
    const route = routes[key] || routes.default;
    if (typeof route === 'function') return route({ url, path, body: init.body ? JSON.parse(init.body) : undefined, calls });
    const [status, json] = route || [404, { errors: [{ code: 'not_found', description: `no mock route for ${key}` }] }];
    return new Response(JSON.stringify(json), { status, headers: { 'Content-Type': 'application/json' } });
  };
  return { fetchImpl, calls };
}

const billPaid = (over = {}) => ({
  object: 'bill', id: 'bill-1', status: 'PAID', value: 187.4, fee: 0,
  identificationField: electricity.line, dueDate: '2026-12-18', paymentDate: '2026-12-08',
  transactionReceiptUrl: 'https://www.asaas.com/comprovantes/00016578',
  externalReference: 'vila-test-1', ...over,
});

test('constructor refuses production and non-sandbox keys', () => {
  assert.throws(() => new AsaasGateway({ apiKey: KEY, environment: 'production' }), /only the sandbox/);
  assert.throws(() => new AsaasGateway({ apiKey: '$aact_prod_xxx' }), /non-sandbox API key/);
  assert.throws(() => new AsaasGateway({ apiKey: '' }), /credentials missing/);
  const gw = new AsaasGateway({ apiKey: KEY });
  assert.equal(gw.name, 'asaas-sandbox');
  assert.equal(gw.simulated, false);
});

test('status mapping covers the Asaas bill lifecycle', () => {
  assert.equal(normalizeStatus('PAID'), 'paid');
  for (const s of ['FAILED', 'CANCELLED', 'REFUNDED']) assert.equal(normalizeStatus(s), 'failed');
  for (const s of ['PENDING', 'BANK_PROCESSING', 'AWAITING_CHECKOUT_RISK_ANALYSIS_REQUEST']) assert.equal(normalizeStatus(s), 'pending');
});

test('preview uses the rail simulation when available and falls back to local validation', async () => {
  const { fetchImpl } = mockFetch({
    'POST /bill/simulate': [200, { fee: 0, bankSlipInfo: { identificationField: electricity.line, value: 187.4, dueDate: '2026-12-18', beneficiaryName: 'Andre de Carvalho Gomes', beneficiaryCpfCnpj: '22054122807' } }],
  });
  const gw = new AsaasGateway({ apiKey: KEY, fetchImpl });
  const p = await gw.preview(electricity.line);
  assert.equal(p.beneficiaryName, 'Andre de Carvalho Gomes');
  assert.equal(p.beneficiaryTaxId, '22054122807');
  assert.equal(p.amountCents, 18740);
  assert.equal(p.dueDate, '2026-12-18');

  // Rail simulation unavailable (404 in the mock): local validation still answers.
  const { fetchImpl: fetch2 } = mockFetch({});
  const gw2 = new AsaasGateway({ apiKey: KEY, fetchImpl: fetch2 });
  const p2 = await gw2.preview(electricity.line);
  assert.equal(p2.amountCents, 18740);
  assert.equal(p2.beneficiaryName, null);
  await assert.rejects(gw2.preview('123'), /invalid line/);
});

test('pay posts the digitable line with the bill tag and maps the status', async () => {
  const { fetchImpl, calls } = mockFetch({
    'POST /bill': [200, { ...billPaid({ status: 'PENDING' }), id: 'bill-2' }],
  });
  const gw = new AsaasGateway({ apiKey: KEY, fetchImpl });
  const r = await gw.pay({ line: electricity.line, amountCents: 18740, description: 'test', tags: ['vila-test-1'] });
  assert.equal(r.id, 'bill-2');
  assert.equal(r.status, 'pending');
  assert.equal(r.gatewayStatus, 'PENDING');
  assert.equal(calls[0].headers.access_token, KEY);
  assert.equal(calls[0].headers['User-Agent'], 'vila-estelar-bill-settlement/1.0');
  assert.equal(calls[0].body.identificationField, electricity.line);
  assert.equal(calls[0].body.externalReference, 'vila-test-1');
});

test('getPayment maps PAID and findPayment prefers a paid bill with the same reference', async () => {
  const { fetchImpl } = mockFetch({
    'GET /bill/bill-1': [200, billPaid()],
    'GET /bill': [200, { hasMore: false, totalCount: 2, data: [billPaid({ id: 'bill-old', status: 'PENDING' }), billPaid()] }],
  });
  const gw = new AsaasGateway({ apiKey: KEY, fetchImpl });
  const one = await gw.getPayment({ id: 'bill-1' });
  assert.equal(one.status, 'paid');
  assert.equal(one.amountCents, 18740);
  const found = await gw.findPayment({ tags: ['vila-test-1'] });
  assert.equal(found.id, 'bill-1');
  assert.equal(found.status, 'paid');
  assert.equal(await gw.findPayment({ tags: ['nothing-here'] }), null);
});

test('receipt hashes the served receipt, or the paid bill JSON when there is none', async () => {
  const receiptBytes = Buffer.from('%PDF-fake-receipt');
  const { fetchImpl } = mockFetch({
    'GET /bill/bill-1': [200, billPaid()],
    default: async ({ url }) => {
      if (/comprovantes/.test(url)) {
        return new Response(receiptBytes, { status: 200, headers: { 'Content-Type': 'application/pdf' } });
      }
      return new Response(JSON.stringify({ errors: [{ code: 'not_found', description: 'Not found' }] }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    },
  });
  const gw = new AsaasGateway({ apiKey: KEY, fetchImpl });
  const r = await gw.receipt({ id: 'bill-1' });
  assert.equal(r.mediaType, 'application/pdf');
  assert.equal(r.sha256, createHash('sha256').update(receiptBytes).digest('hex'));
  assert.equal(r.simulated, false);

  const { fetchImpl: fetch2 } = mockFetch({
    'GET /bill/bill-1': [200, billPaid({ transactionReceiptUrl: null })],
  });
  const gw2 = new AsaasGateway({ apiKey: KEY, fetchImpl: fetch2 });
  const r2 = await gw2.receipt({ id: 'bill-1' });
  assert.equal(r2.mediaType, 'application/json');
  assert.match(r2.sha256, /^[0-9a-f]{64}$/);
  await assert.rejects(new AsaasGateway({ apiKey: KEY, fetchImpl }).receipt({ id: 'bill-9' }), /404/);
});

test('pay funds the sandbox balance once and retries after an insufficient-balance error', async () => {
  let attempts = 0;
  const { fetchImpl, calls } = mockFetch({
    'POST /bill': () => {
      attempts += 1;
      if (attempts === 1) return new Response(JSON.stringify({ errors: [{ code: 'insufficient_balance', description: 'Saldo insuficiente' }] }), { status: 400, headers: { 'Content-Type': 'application/json' } });
      return new Response(JSON.stringify({ ...billPaid({ status: 'PENDING' }), id: 'bill-3' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
    'GET /finance/balance': [200, { balance: 0 }],
    'GET /customers': [200, { data: [{ id: 'cus-1' }] }],
    'POST /payments': [200, { id: 'pay-1' }],
    'POST /sandbox/payment/pay-1/confirm': [200, { id: 'pay-1', status: 'RECEIVED' }],
  });
  const gw = new AsaasGateway({ apiKey: KEY, fetchImpl });
  const r = await gw.pay({ line: electricity.line, amountCents: 18740, tags: ['vila-test-1'] });
  assert.equal(r.id, 'bill-3');
  assert.equal(attempts, 2);
  assert.ok(calls.some((c) => c.url.endsWith('/sandbox/payment/pay-1/confirm')));
});

test('a permission error is NOT treated as a balance problem', async () => {
  const { fetchImpl } = mockFetch({
    'POST /bill': [403, { errors: [{ code: 'insufficient_permission', description: 'A chave de API fornecida não possui permissão para realizar operações de saque via API.' }] }],
  });
  const gw = new AsaasGateway({ apiKey: KEY, fetchImpl });
  await assert.rejects(gw.pay({ line: electricity.line, amountCents: 18740, tags: ['vila-test-1'] }), /insufficient_permission/);
});

test('issueSandboxBoleto reuses the sandbox customer and validates the returned line', async () => {
  const { fetchImpl, calls } = mockFetch({
    'GET /customers': [200, { data: [{ id: 'cus-9' }] }],
    'POST /payments': [200, { id: 'pay-9' }],
    'GET /payments/pay-9/identificationField': [200, { identificationField: electricity.line, barCode: '34191166600000950001090004587201238804421000' }],
  });
  const gw = new AsaasGateway({ apiKey: KEY, fetchImpl });
  const b = await gw.issueSandboxBoleto({ amountCents: 18740, name: 'Família Vila Estelar (sandbox)', due: '2026-12-18', description: 'test' });
  assert.equal(b.line, electricity.line);
  assert.equal(b.amountCents, 18740);
  const chargeCall = calls.find((c) => c.url.endsWith('/payments') && c.method === 'POST');
  assert.equal(chargeCall.body.billingType, 'BOLETO');
  assert.equal(chargeCall.body.value, 187.4);
  assert.equal(chargeCall.body.dueDate, '2026-12-18');
});

test('parseWebhook decodes a bill event and maps its status', async () => {
  const { fetchImpl } = mockFetch({});
  const gw = new AsaasGateway({ apiKey: KEY, fetchImpl });
  const ev = await gw.parseWebhook({ content: JSON.stringify({ event: 'BILL_PAID', bill: billPaid() }) });
  assert.equal(ev.paymentId, 'bill-1');
  assert.equal(ev.status, 'paid');
  assert.deepEqual(ev.tags, ['vila-test-1']);
});
