// Stellar Testnet access for the settlement contract: simulation (RPC preflight), signing,
// submission, confirmation polling and pending-hash reconciliation.
//
// Every submitted transaction is recorded with: hash, ledger, status, the RPC preflight estimate
// (minimum resource fee + inclusion fee) and the fee actually charged by the network
// (`TransactionResult.feeCharged`). A simulation that fails is NOT submitted and costs nothing.
import { spawnSync } from 'node:child_process';
import {
  Address, BASE_FEE, Contract, Keypair, Networks, TransactionBuilder, nativeToScVal, rpc, scValToNative,
} from '@stellar/stellar-sdk';

export const TESTNET = {
  rpcUrl: process.env.STELLAR_RPC_URL || 'https://soroban-testnet.stellar.org',
  passphrase: Networks.TESTNET,
  explorer: 'https://stellar.expert/explorer/testnet',
};

export const STATUS = ['Funding', 'Funded', 'Locked', 'Settled', 'Refunding'];
export const ERRORS = {
  1: 'InvalidGoal', 2: 'BillExists', 3: 'UnknownBill', 4: 'InvalidAmount', 5: 'ExceedsRemaining',
  6: 'WrongStatus', 7: 'LockActive', 8: 'LockExpired', 9: 'InvalidWindow', 10: 'NothingToRefund',
  11: 'TransferFailed',
};

export const txUrl = (hash) => `${TESTNET.explorer}/tx/${hash}`;
export const contractUrl = (id) => `${TESTNET.explorer}/contract/${id}`;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Typed Soroban arguments. */
export const arg = {
  u32: (v) => nativeToScVal(Number(v), { type: 'u32' }),
  i128: (v) => nativeToScVal(BigInt(v), { type: 'i128' }),
  bytes: (buf) => nativeToScVal(Buffer.from(buf), { type: 'bytes' }),
  address: (g) => new Address(g).toScVal(),
  symbol: (s) => nativeToScVal(s, { type: 'symbol' }),
  string: (s) => nativeToScVal(String(s), { type: 'string' }),
  bool: (b) => nativeToScVal(!!b, { type: 'bool' }),
};

/** Load a Stellar CLI identity's keypair without printing it. */
export function identity(alias) {
  const r = spawnSync(process.env.STELLAR_BIN || 'stellar', ['keys', 'secret', alias], { encoding: 'utf8' });
  if (r.status !== 0) throw Error(`Stellar CLI identity "${alias}" is missing. Run: stellar keys generate ${alias} --network testnet --fund`);
  return Keypair.fromSecret(r.stdout.trim());
}

function contractError(text) {
  const m = /Error\(Contract, #(\d+)\)/.exec(String(text));
  return m ? { code: Number(m[1]), name: ERRORS[m[1]] || 'Unknown' } : null;
}

function decode(value) {
  if (value === undefined || value === null) return null;
  return toPlain(scValToNative(value));
}

export function toPlain(v) {
  if (typeof v === 'bigint') return v.toString();
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return Buffer.from(v).toString('hex');
  if (Array.isArray(v)) return v.map(toPlain);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toPlain(x)]));
  return v;
}

/** Fee actually charged by the network, with its resource/rent breakdown and refund. */
function chargedFees(r) {
  try {
    const f = toPlain(rpc.inspectChargedFees(r));
    return { feeChargedStroops: f.charged.total, feeBreakdown: f };
  } catch (e) {
    return { feeChargedStroops: null, feeBreakdownError: e.message };
  }
}

export class SettlementChain {
  constructor({ contractId, readSource, rpcUrl = TESTNET.rpcUrl, passphrase = TESTNET.passphrase, onPending, onResolved } = {}) {
    if (!contractId) throw Error('contractId is required');
    this.readSource = readSource; // any funded testnet account; simulation needs a real source
    this.contractId = contractId;
    this.contract = new Contract(contractId);
    this.server = new rpc.Server(rpcUrl);
    this.passphrase = passphrase;
    this.onPending = onPending || (() => {});
    this.onResolved = onResolved || (() => {});
  }

  async #build(sourcePublicKey, method, args) {
    const account = await this.server.getAccount(sourcePublicKey);
    return new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: this.passphrase })
      .addOperation(this.contract.call(method, ...args))
      .setTimeout(60)
      .build();
  }

  /** Read-only call through simulation (no signature, no fee). */
  async read(method, args = [], source) {
    const src = source || this.readSource;
    if (!src) throw Error('read() needs a funded testnet account as source');
    const tx = await this.#build(src, method, args);
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      const err = contractError(sim.error);
      const e = Error(`${method} simulation failed: ${err ? err.name : sim.error}`);
      e.contractError = err;
      throw e;
    }
    return decode(sim.result?.retval);
  }

  async bill(id, source) {
    const b = await this.read('bill', [arg.u32(id)], source);
    return { ...b, status: STATUS[b.status] ?? b.status, statusCode: b.status };
  }

  async balance(address, assetContractId, source) {
    const asset = new Contract(assetContractId);
    const account = await this.server.getAccount(source || this.readSource);
    const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: this.passphrase })
      .addOperation(asset.call('balance', arg.address(address))).setTimeout(60).build();
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw Error('balance simulation failed: ' + sim.error);
    return decode(sim.result.retval);
  }

  /** RPC preflight only: estimated fee in stroops, or the contract error. Nothing is sent. */
  async estimate(publicKey, method, args) {
    const tx = await this.#build(publicKey, method, args);
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) return { ok: false, contractError: contractError(sim.error) };
    return { ok: true, rpcEstimateStroops: (BigInt(sim.minResourceFee) + BigInt(BASE_FEE)).toString() };
  }

  async latestLedger() {
    return (await this.server.getLatestLedger()).sequence;
  }

  /**
   * Simulate, sign and submit a state-changing call.
   * Returns { status: 'SUCCESS'|'FAILED'|'PENDING'|'EXPIRED'|'REJECTED_IN_SIMULATION', … }.
   */
  async invoke(keypair, method, args, { label = method, confirmAttempts = 30 } = {}) {
    const tx = await this.#build(keypair.publicKey(), method, args);
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      const err = contractError(sim.error);
      return {
        label, method, status: 'REJECTED_IN_SIMULATION', submitted: false, feeChargedStroops: '0',
        contractError: err, source: keypair.publicKey(),
        note: 'Preflight rejected the call; nothing was signed or sent, so no fee was charged.',
      };
    }
    const rpcEstimateStroops = (BigInt(sim.minResourceFee) + BigInt(BASE_FEE)).toString();
    const prepared = rpc.assembleTransaction(tx, sim).build();
    prepared.sign(keypair);
    const hash = Buffer.from(prepared.hash()).toString('hex');
    const pending = { hash, label, method, source: keypair.publicKey(), maxTime: Number(prepared.timeBounds?.maxTime || 0) };
    this.onPending(pending); // persisted BEFORE sending, so a crash can be reconciled by hash
    const sent = await this.server.sendTransaction(prepared);
    if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER') {
      const rejected = { ...pending, status: 'FAILED', submitted: false, sendStatus: sent.status, rpcEstimateStroops, feeChargedStroops: '0' };
      this.onResolved(rejected);
      return rejected;
    }
    const confirmed = await this.confirm(pending, confirmAttempts);
    return { ...confirmed, rpcEstimateStroops };
  }

  /** Poll a submitted hash. Also used to reconcile a hash saved by an interrupted run. */
  async confirm(pending, attempts = 30) {
    for (let i = 0; i < attempts; i++) {
      const r = await this.server.getTransaction(pending.hash);
      if (r.status === 'SUCCESS' || r.status === 'FAILED') {
        const result = {
          ...pending,
          status: r.status,
          submitted: true,
          ledger: r.ledger,
          ...chargedFees(r),
          returnValue: r.status === 'SUCCESS' ? decode(r.returnValue) : null,
          explorerUrl: txUrl(pending.hash),
        };
        this.onResolved(result);
        return result;
      }
      if (r.status === 'NOT_FOUND' && pending.maxTime && Number(r.latestLedgerCloseTime) > pending.maxTime + 10) {
        const expired = { ...pending, status: 'EXPIRED', submitted: true, feeChargedStroops: '0', explorerUrl: txUrl(pending.hash) };
        this.onResolved(expired);
        return expired;
      }
      await pause(1500);
    }
    return { ...pending, status: 'PENDING', submitted: true, explorerUrl: txUrl(pending.hash) };
  }
}
