// Steps shared by the demo scripts. Every on-chain step is a real Stellar Testnet transaction.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scValToNative, xdr } from '@stellar/stellar-sdk';
import { arg } from '../../agent/chain.mjs';
import { parseBoleto } from '../../agent/boleto.mjs';
import { docHash } from '../../agent/payout-agent.mjs';
import { SAMPLE_BILLS } from '../../agent/samples.mjs';
import { ALIASES, EVIDENCE, ctg, goalStroopsFor, log, parseTxHash, xlm } from './lib.mjs';

export function newBillId(offset = 0) {
  if (process.env.BILL_ID) return Number(process.env.BILL_ID) + offset;
  return (Math.floor(Date.now() / 1000) % 400_000_000) * 10 + offset;
}

/** Bill document for a sample. With a real (non-simulated) gateway that can issue sandbox
 *  boletos, a sandbox boleto is issued first and its line is the document. */
export async function billDocument(key, gw) {
  const sample = SAMPLE_BILLS.find((s) => s.key === key);
  if (!gw.simulated && gw.issueSandboxBoleto) {
    const due = sample.dueDate >= new Date().toISOString().slice(0, 10) ? sample.dueDate : new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
    const b = await gw.issueSandboxBoleto({ amountCents: sample.brlCents, name: 'Família Vila Estelar (sandbox)', taxId: '012.345.678-90', due, description: sample.label });
    const parsed = parseBoleto(b.line);
    return { label: sample.label + ` — ${gw.name} sandbox boleto ` + b.id, kind: 'bank', brlCents: parsed.amountCents, dueDate: parsed.dueDate, line: parsed.line, source: `${gw.name}-sandbox-boleto` };
  }
  return { label: sample.label, kind: sample.kind, brlCents: sample.brlCents, dueDate: sample.dueDate, line: sample.line, source: 'synthetic-sample (SIMULATED document)' };
}

/** Register a bill with `ctg invoke` (Caatinga) and capture its receipt from RPC. */
export async function registerWithCaatinga(chain, id, doc) {
  const goal = goalStroopsFor(doc.brlCents);
  const dueYmd = Number((doc.dueDate || '').replaceAll('-', '') || 0);
  const hashHex = docHash(doc).toString('hex');
  const args = [arg.u32(id), arg.bytes(Buffer.from(hashHex, 'hex')), arg.i128(goal), arg.i128(doc.brlCents), arg.u32(dueYmd)];
  const est = await chain.estimate(chain.readSource, 'register_bill', args);
  log(`$ ctg invoke settlement.register_bill --id ${id} --goal ${goal} (${xlm(goal)} XLM for R$ ${(doc.brlCents / 100).toFixed(2)})`);
  const out = ctg(['invoke', 'settlement.register_bill', '--network', 'testnet', '--no-resolve-aliases', '--source', ALIASES.admin, '--',
    '--id', String(id), '--doc_hash', hashHex, '--goal', String(goal), '--brl_cents', String(doc.brlCents), '--due_date', String(dueYmd)]);
  // ctg 3.14.1 prints the return value but not the transaction hash (see FRICTION.md), so the
  // hash is recovered from Horizon: the admin's newest InvokeContract operation on this contract
  // calling register_bill.
  const hash = parseTxHash(out.text) || await findInvoke(chain.readSource, chain.contractId, 'register_bill');
  if (!hash) throw Error('Could not locate the register_bill transaction:\n' + out.text);
  const r = await chain.confirm({ hash, label: `register_bill ${id} (ctg invoke)`, method: 'register_bill', source: chain.readSource });
  log(`  register_bill: ${r.status} ${r.explorerUrl}`);
  return { ...r, rpcEstimateStroops: est.rpcEstimateStroops, via: 'ctg invoke', docHash: hashHex, goalStroops: goal.toString() };
}

async function findInvoke(account, contractId, fn) {
  for (let i = 0; i < 10; i++) {
    const r = await fetch(`https://horizon-testnet.stellar.org/accounts/${account}/operations?order=desc&limit=10`);
    const ops = (await r.json())._embedded.records;
    for (const op of ops) {
      if (op.type !== 'invoke_host_function' || !/InvokeContract/.test(op.function || '')) continue;
      const [target, method] = (op.parameters || []).map((p) => scValToNative(xdr.ScVal.fromXDR(p.value, 'base64')));
      if (String(target) === contractId && String(method) === fn) return op.transaction_hash;
    }
    await new Promise((res) => setTimeout(res, 1500));
  }
  return null;
}

export async function step(chain, keypair, method, args, label) {
  const r = await chain.invoke(keypair, method, args, { label });
  log(`  ${label}: ${r.status}${r.explorerUrl ? ' ' + r.explorerUrl : ''}${r.contractError ? ' → ' + r.contractError.name : ''}`);
  return r;
}

export function saveReceipt(id, receipt) {
  const dir = path.join(EVIDENCE, 'receipts');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `bill-${id}.${receipt.mediaType === 'application/pdf' ? 'pdf' : 'json'}`);
  writeFileSync(file, receipt.bytes);
  return path.relative(path.resolve(EVIDENCE, '../..'), file);
}

export function caatingaRead(id) {
  const r = ctg(['read', 'settlement.bill', '--network', 'testnet', '--no-resolve-aliases', '--source', ALIASES.admin, '--', '--id', String(id)]);
  return r.text.split('\n').filter((l) => l.includes('{') || l.includes('"')).join('\n');
}
