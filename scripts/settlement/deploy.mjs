// Reproducible deployment with Caatinga on Stellar Testnet.
//   1. ensure funded Stellar CLI identities (friendbot)       4. ctg estimate deploy (advisory)
//   2. ctg build settlement                                   5. ctg deploy settlement --force
//   3. stellar contract upload (so the estimate can run)       6. ctg read checks + evidence
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  ALIASES, NATIVE_SAC, ROOT, artifacts, ctg, ensureIdentity, findAccountOp, horizonTx, log, parseTxHash,
  stellar, writeEvidence,
} from './lib.mjs';
import { contractUrl } from '../../agent/chain.mjs';

const wasmPath = 'contracts/settlement/target/wasm32v1-none/release/settlement.wasm';
const addresses = Object.fromEntries(Object.entries(ALIASES).map(([k, a]) => [k, ensureIdentity(a)]));
log('Identities (testnet, friendbot-funded):', addresses);
process.env.SETTLEMENT_ADMIN = addresses.admin;
process.env.SETTLEMENT_AGENT = addresses.agent;
process.env.SETTLEMENT_ASSET = stellar(['contract', 'id', 'asset', '--asset', 'native', '--network', 'testnet']).text.trim();
if (process.env.SETTLEMENT_ASSET !== NATIVE_SAC) throw Error('Unexpected native SAC id ' + process.env.SETTLEMENT_ASSET);

log('\n$ ctg build settlement');
const build = ctg(['build', 'settlement']);
const wasmHash = createHash('sha256').update(readFileSync(`${ROOT}/${wasmPath}`)).digest('hex');
log(build.text.split('\n').slice(0, 2).join('\n'), '\nWASM sha256', wasmHash);

log('\n$ stellar contract upload');
const upload = stellar(['contract', 'upload', '--wasm', wasmPath, '--source', ALIASES.admin, '--network', 'testnet']);
const uploadHash = parseTxHash(upload.text);
const uploadTx = uploadHash ? await horizonTx(uploadHash) : {
  note: 'WASM already present on testnet; this run sent no upload. Earlier upload by the admin:',
  ...(await findAccountOp(addresses.admin, (op) => /UploadContractWasm/.test(op.function || ''))),
};
log(uploadHash ? `upload tx ${uploadHash}` : uploadTx.note);

log('\n$ ctg estimate deploy settlement');
const estimate = ctg(['estimate', 'deploy', 'settlement', '--network', 'testnet', '--source', ALIASES.admin]);
log(estimate.text);
const num = (re) => { const m = re.exec(estimate.text); return m ? m[1] : null; };
const est = { inclusion: num(/Inclusion fee: (\d+)/), resource: num(/Resource fee: (\d+)/), total: num(/Total \(estimate\): (\d+)/) };

log('\n$ ctg deploy settlement --force');
const deploy = ctg(['deploy', 'settlement', '--network', 'testnet', '--source', ALIASES.admin, '--force']);
log(deploy.text);
const art = artifacts().networks.testnet.contracts.settlement;
const deployTx = await findAccountOp(addresses.admin, (op) => op.type === 'invoke_host_function' && /CreateContract/.test(op.function || ''));

log('\n$ ctg read settlement.{asset,agent,admin}');
const reads = {};
for (const m of ['asset', 'agent', 'admin']) {
  const r = ctg(['read', `settlement.${m}`, '--network', 'testnet', '--source', ALIASES.admin]);
  reads[m] = (/"([A-Z0-9]{56})"/.exec(r.text) || [])[1];
}
log(reads);
if (reads.asset !== NATIVE_SAC || reads.agent !== addresses.agent || reads.admin !== addresses.admin)
  throw Error('Deployed constructor arguments do not match the intended configuration.');

const stamp = new Date().toISOString();
writeEvidence('deployment.json', {
  network: 'testnet',
  createdAt: stamp,
  contractId: art.contractId,
  contractUrl: contractUrl(art.contractId),
  wasmHash: art.wasmHash,
  localWasmSha256: wasmHash,
  assetContractId: NATIVE_SAC,
  assetContractUrl: contractUrl(NATIVE_SAC),
  actors: addresses,
  constructorReadBack: reads,
  tools: {
    caatinga: art.metadata?.caatingaVersion,
    stellar: stellar(['--version']).text.split('\n')[0],
    rustc: art.metadata?.rustcVersion,
    gitCommit: art.metadata?.gitCommit || null,
  },
  transactions: { upload: uploadTx, deploy: deployTx },
  deployFee: {
    scope: 'Contract instance creation after the WASM upload. The upload is listed separately.',
    ctgEstimate: est,
    actualFeeStroops: deployTx?.feeChargedStroops || null,
    differenceStroops: deployTx && est.total ? String(BigInt(deployTx.feeChargedStroops) - BigInt(est.total)) : null,
  },
  artifact: art,
});
writeEvidence('estimates.txt', `# ${stamp} · ctg estimate deploy settlement --network testnet --source ${ALIASES.admin}\n${estimate.text}\n`);
log('\nDeployed', art.contractId, contractUrl(art.contractId));
