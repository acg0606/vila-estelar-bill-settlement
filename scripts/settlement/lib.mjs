// Shared helpers for the reproducible Stellar Testnet scripts.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SettlementChain, TESTNET, identity, txUrl } from '../../agent/chain.mjs';
import { MockGateway } from '../../agent/gateways/mock.mjs';
import { AgentStore } from '../../agent/store.mjs';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
export const EVIDENCE = path.resolve(process.env.EVIDENCE_DIR || path.join(ROOT, 'evidence/settlement'));
export const NATIVE_SAC = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
export const ALIASES = {
  admin: process.env.SETTLEMENT_ADMIN_ALIAS || 'settlement-admin',
  agent: process.env.SETTLEMENT_AGENT_ALIAS || 'settlement-agent',
  ana: process.env.SUPPORTER_A_ALIAS || 'supporter-ana',
  bruno: process.env.SUPPORTER_B_ALIAS || 'supporter-bruno',
};

// ASSUMPTION — fixed demo conversion rate, NOT a market price. The escrow asset is native test
// XLM; BRL values are bill metadata. The goal in stroops is ceil(centavos / BRL_PER_XLM / 100 × 10^7).
export const DEMO_BRL_PER_XLM = Number(process.env.DEMO_BRL_PER_XLM || '2.00');
export function goalStroopsFor(brlCents) {
  const cents = BigInt(brlCents);
  const ratePerXlmCents = BigInt(Math.round(DEMO_BRL_PER_XLM * 100));
  return ((cents * 10_000_000n) + ratePerXlmCents - 1n) / ratePerXlmCents;
}
export const xlm = (stroops) => (Number(BigInt(stroops)) / 1e7).toFixed(7);

export const sh = (bin, args, { allowFail = false, env } = {}) => {
  const r = spawnSync(bin, args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', ...env }, maxBuffer: 20_000_000, timeout: 600_000 });
  const text = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
  if (r.status !== 0 && !allowFail) throw Error(`${bin} ${args.slice(0, 3).join(' ')} failed:\n${text.slice(-2000)}`);
  return { status: r.status, text };
};
export const ctg = (args, opts) => sh(path.join(ROOT, 'node_modules/.bin/ctg'), args, opts);
export const stellar = (args, opts) => sh(process.env.STELLAR_BIN || 'stellar', args, opts);

export function ensureIdentity(alias) {
  const r = stellar(['keys', 'address', alias], { allowFail: true });
  if (r.status === 0) return r.text.split('\n').pop().trim();
  stellar(['keys', 'generate', alias, '--network', 'testnet', '--fund']);
  return stellar(['keys', 'address', alias]).text.split('\n').pop().trim();
}

export function artifacts() {
  return JSON.parse(readFileSync(path.join(ROOT, 'caatinga.artifacts.json'), 'utf8'));
}
export function contractId() {
  const id = process.env.SETTLEMENT_CONTRACT_ID || artifacts().networks?.testnet?.contracts?.settlement?.contractId;
  if (!id) throw Error('No settlement contract in caatinga.artifacts.json. Run: npm run deploy');
  return id;
}

export function setup() {
  const addresses = Object.fromEntries(Object.entries(ALIASES).map(([k, a]) => [k, ensureIdentity(a)]));
  const keys = Object.fromEntries(Object.entries(ALIASES).map(([k, a]) => [k, identity(a)]));
  const store = new AgentStore(process.env.AGENT_STATE_FILE || path.join(ROOT, '.local/agent-state.json'));
  const chain = new SettlementChain({ contractId: contractId(), readSource: addresses.admin, onPending: (p) => store.addPending(p), onResolved: (r) => store.resolvePending(r.hash, r) });
  return { addresses, keys, store, chain };
}

/**
 * Gateway selection. GATEWAY=starkbank uses the real Stark Bank sandbox adapter (credentials
 * required); GATEWAY=asaas uses the real Asaas sandbox adapter (ASAAS_API_KEY required).
 * Anything else — including the default when credentials are absent — uses the clearly
 * labelled SIMULATED mock gateway.
 */
export async function gateway() {
  const wanted = process.env.GATEWAY || (process.env.STARKBANK_PROJECT_ID ? 'starkbank' : 'mock');
  if (wanted === 'starkbank') {
    const { StarkBankGateway } = await import('../../agent/gateways/starkbank.mjs');
    return new StarkBankGateway();
  }
  if (wanted === 'asaas') {
    const { AsaasGateway } = await import('../../agent/gateways/asaas.mjs');
    return new AsaasGateway();
  }
  return new MockGateway({ file: process.env.MOCK_GATEWAY_FILE || path.join(ROOT, '.local/mock-gateway.json') });
}

export async function balances(chain, addresses, source) {
  const out = {};
  for (const [k, a] of Object.entries({ ...addresses, contract: chain.contractId })) {
    out[k] = await chain.balance(a, NATIVE_SAC, source);
  }
  return out;
}

export function writeEvidence(name, data) {
  mkdirSync(EVIDENCE, { recursive: true });
  const file = path.join(EVIDENCE, name);
  writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n');
  return file;
}

export function parseTxHash(text) {
  const m = /(?:\/tx\/|transaction[: ]+)([a-f0-9]{64})/i.exec(text);
  return m ? m[1] : null;
}

export async function horizonTx(hash) {
  const r = await fetch(`https://horizon-testnet.stellar.org/transactions/${hash}`);
  if (!r.ok) throw Error('Horizon lookup failed for ' + hash);
  const t = await r.json();
  return { hash, ledger: t.ledger, feeChargedStroops: String(t.fee_charged), createdAt: t.created_at, successful: t.successful, explorerUrl: txUrl(hash) };
}

/** Find the newest transaction of `account` whose operation matches `predicate` (Horizon). */
export async function findAccountOp(account, predicate) {
  const r = await fetch(`https://horizon-testnet.stellar.org/accounts/${account}/operations?order=desc&limit=20`);
  const ops = (await r.json())._embedded.records;
  const op = ops.find(predicate);
  return op ? horizonTx(op.transaction_hash) : null;
}

export const log = (...a) => console.log(...a);
export { TESTNET, txUrl, existsSync };
