#![no_std]
//! Vila Estelar · Bill Settlement escrow.
//!
//! Supporters fund a registered Brazilian bill (boleto or utility bill) in native XLM through
//! the Stellar Asset Contract. The contract holds the funds. A payout agent locks the funded bill,
//! pays the real-world bill on a payment rail off-chain, and calls `settle` with the hash of the
//! payment receipt. Only then are the escrowed funds released to the agent ("paid → released").
//! A failed payment returns the bill to `Funded` (retry) or `Refunding` (supporters withdraw).
//! A lock that outlives its ledger window can be expired by anyone.
//!
//! The boleto line itself never goes on-chain: `doc_hash` is a SHA-256 commitment computed
//! off-chain over the digitable line and document. BRL values are informational metadata.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    Env, String, Symbol,
};

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Status {
    /// Accepting contributions; `funded < goal`.
    Funding = 0,
    /// `funded == goal`; waiting for the payout agent.
    Funded = 1,
    /// The agent reserved the bill and is paying it off-chain until `lock_expires`.
    Locked = 2,
    /// The real-world bill was paid and the escrow was released to the agent.
    Settled = 3,
    /// The bill will not be paid; each supporter can withdraw their contribution.
    Refunding = 4,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Bill {
    /// SHA-256 of the canonical bill document (digitable line + metadata), computed off-chain.
    pub doc_hash: BytesN<32>,
    /// Escrow target in stroops of the configured asset (native XLM).
    pub goal: i128,
    /// Amount currently held for this bill, in stroops.
    pub funded: i128,
    /// Face value of the Brazilian bill in centavos (informational).
    pub brl_cents: i128,
    /// Due date as YYYYMMDD (informational; 0 when the document has none).
    pub due_date: u32,
    pub status: Status,
    /// Number of payout attempts (each `lock_payout` increments it).
    pub attempts: u32,
    /// Last ledger (inclusive) at which `settle` is accepted for the current lock.
    pub lock_expires: u32,
    /// SHA-256 of the payment receipt, set by `settle`.
    pub receipt_hash: Option<BytesN<32>>,
    /// Gateway payment identifier, set by `settle`.
    pub gateway_ref: Option<String>,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Admin,
    Asset,
    Agent,
    Bill(u32),
    Share(u32, Address),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum SettlementError {
    InvalidGoal = 1,
    BillExists = 2,
    UnknownBill = 3,
    InvalidAmount = 4,
    ExceedsRemaining = 5,
    WrongStatus = 6,
    LockActive = 7,
    LockExpired = 8,
    InvalidWindow = 9,
    NothingToRefund = 10,
    TransferFailed = 11,
}

#[contractevent(topics = ["settlement", "registered"])]
pub struct Registered {
    #[topic]
    pub id: u32,
    pub doc_hash: BytesN<32>,
    pub goal: i128,
    pub brl_cents: i128,
}

#[contractevent(topics = ["settlement", "contributed"])]
pub struct Contributed {
    #[topic]
    pub id: u32,
    #[topic]
    pub donor: Address,
    pub amount: i128,
    pub funded: i128,
}

#[contractevent(topics = ["settlement", "locked"])]
pub struct Locked {
    #[topic]
    pub id: u32,
    pub attempt: u32,
    pub lock_expires: u32,
}

#[contractevent(topics = ["settlement", "settled"])]
pub struct Settled {
    #[topic]
    pub id: u32,
    pub receipt_hash: BytesN<32>,
    pub gateway_ref: String,
    pub amount: i128,
}

#[contractevent(topics = ["settlement", "failed"])]
pub struct PayoutFailed {
    #[topic]
    pub id: u32,
    pub attempt: u32,
    pub reason: Symbol,
    pub retry: bool,
}

#[contractevent(topics = ["settlement", "expired"])]
pub struct LockExpiredEvent {
    #[topic]
    pub id: u32,
    pub attempt: u32,
}

#[contractevent(topics = ["settlement", "cancelled"])]
pub struct Cancelled {
    #[topic]
    pub id: u32,
}

#[contractevent(topics = ["settlement", "refunded"])]
pub struct Refunded {
    #[topic]
    pub id: u32,
    #[topic]
    pub donor: Address,
    pub amount: i128,
}

/// Lock windows are bounded so that funds can never be reserved for long.
pub const MIN_LOCK_LEDGERS: u32 = 2;
pub const MAX_LOCK_LEDGERS: u32 = 17_280; // ~24 h at ~5 s per ledger

#[contract]
pub struct Settlement;

// Same TTL policy as the upstream Recovery contract: renew to ~90 days when below ~30 days.
fn renew(env: &Env, key: Option<&Key>) {
    let target = env.storage().max_ttl().min(90 * 17_280);
    let threshold = target.min(30 * 17_280);
    env.storage().instance().extend_ttl(threshold, target);
    if let Some(key) = key {
        env.storage().persistent().extend_ttl(key, threshold, target);
    }
}

fn admin(env: &Env) -> Address {
    env.storage().instance().get(&Key::Admin).unwrap()
}

fn agent(env: &Env) -> Address {
    env.storage().instance().get(&Key::Agent).unwrap()
}

fn token(env: &Env) -> token::Client<'_> {
    let asset: Address = env.storage().instance().get(&Key::Asset).unwrap();
    token::Client::new(env, &asset)
}

fn load(env: &Env, id: u32) -> Result<Bill, SettlementError> {
    env.storage().persistent().get(&Key::Bill(id)).ok_or(SettlementError::UnknownBill)
}

fn save(env: &Env, id: u32, bill: &Bill) {
    let key = Key::Bill(id);
    env.storage().persistent().set(&key, bill);
    renew(env, Some(&key));
}

fn send(env: &Env, from: &Address, to: &Address, amount: i128) -> Result<(), SettlementError> {
    match token(env).try_transfer(from, to, &amount) {
        Ok(Ok(())) => Ok(()),
        _ => Err(SettlementError::TransferFailed),
    }
}

#[contractimpl]
impl Settlement {
    pub fn __constructor(env: Env, admin: Address, asset: Address, agent: Address) {
        env.storage().instance().set(&Key::Admin, &admin);
        env.storage().instance().set(&Key::Asset, &asset);
        env.storage().instance().set(&Key::Agent, &agent);
        renew(&env, None);
    }

    pub fn asset(env: Env) -> Address {
        env.storage().instance().get(&Key::Asset).unwrap()
    }

    pub fn agent(env: Env) -> Address {
        agent(&env)
    }

    pub fn admin(env: Env) -> Address {
        admin(&env)
    }

    /// Admin registers a bill. Terms are immutable once registered.
    pub fn register_bill(
        env: Env,
        id: u32,
        doc_hash: BytesN<32>,
        goal: i128,
        brl_cents: i128,
        due_date: u32,
    ) -> Result<(), SettlementError> {
        admin(&env).require_auth();
        if goal <= 0 || brl_cents <= 0 {
            return Err(SettlementError::InvalidGoal);
        }
        let key = Key::Bill(id);
        if env.storage().persistent().has(&key) {
            return Err(SettlementError::BillExists);
        }
        let bill = Bill {
            doc_hash: doc_hash.clone(),
            goal,
            funded: 0,
            brl_cents,
            due_date,
            status: Status::Funding,
            attempts: 0,
            lock_expires: 0,
            receipt_hash: None,
            gateway_ref: None,
        };
        save(&env, id, &bill);
        Registered { id, doc_hash, goal, brl_cents }.publish(&env);
        Ok(())
    }

    pub fn bill(env: Env, id: u32) -> Result<Bill, SettlementError> {
        load(&env, id)
    }

    /// Amount a supporter currently has held in escrow for a bill.
    pub fn share(env: Env, id: u32, donor: Address) -> i128 {
        env.storage().persistent().get(&Key::Share(id, donor)).unwrap_or(0)
    }

    /// A supporter moves `amount` stroops into escrow. Partial contributions are allowed up to
    /// the remaining goal. Reaching the goal marks the bill `Funded`. Returns the funded total.
    pub fn contribute(env: Env, donor: Address, id: u32, amount: i128) -> Result<i128, SettlementError> {
        donor.require_auth();
        if amount <= 0 {
            return Err(SettlementError::InvalidAmount);
        }
        let mut bill = load(&env, id)?;
        if bill.status != Status::Funding {
            return Err(SettlementError::WrongStatus);
        }
        if amount > bill.goal - bill.funded {
            return Err(SettlementError::ExceedsRemaining);
        }
        send(&env, &donor, &env.current_contract_address(), amount)?;
        // Transfer and bookkeeping commit atomically in the same transaction.
        bill.funded += amount;
        if bill.funded == bill.goal {
            bill.status = Status::Funded;
        }
        let share_key = Key::Share(id, donor.clone());
        let share: i128 = env.storage().persistent().get(&share_key).unwrap_or(0);
        env.storage().persistent().set(&share_key, &(share + amount));
        renew(&env, Some(&share_key));
        save(&env, id, &bill);
        Contributed { id, donor, amount, funded: bill.funded }.publish(&env);
        Ok(bill.funded)
    }

    /// The agent reserves a funded bill for `window` ledgers before paying it off-chain.
    /// Returns the last ledger at which `settle` will be accepted.
    pub fn lock_payout(env: Env, id: u32, window: u32) -> Result<u32, SettlementError> {
        agent(&env).require_auth();
        if !(MIN_LOCK_LEDGERS..=MAX_LOCK_LEDGERS).contains(&window) {
            return Err(SettlementError::InvalidWindow);
        }
        let mut bill = load(&env, id)?;
        if bill.status != Status::Funded {
            return Err(SettlementError::WrongStatus);
        }
        bill.status = Status::Locked;
        bill.attempts += 1;
        bill.lock_expires = env.ledger().sequence() + window;
        save(&env, id, &bill);
        Locked { id, attempt: bill.attempts, lock_expires: bill.lock_expires }.publish(&env);
        Ok(bill.lock_expires)
    }

    /// The agent proves the off-chain payment with the receipt hash and receives the escrow.
    pub fn settle(
        env: Env,
        id: u32,
        receipt_hash: BytesN<32>,
        gateway_ref: String,
    ) -> Result<i128, SettlementError> {
        let agent = agent(&env);
        agent.require_auth();
        let mut bill = load(&env, id)?;
        if bill.status != Status::Locked {
            return Err(SettlementError::WrongStatus);
        }
        if env.ledger().sequence() > bill.lock_expires {
            return Err(SettlementError::LockExpired);
        }
        let amount = bill.funded;
        send(&env, &env.current_contract_address(), &agent, amount)?;
        bill.status = Status::Settled;
        bill.receipt_hash = Some(receipt_hash.clone());
        bill.gateway_ref = Some(gateway_ref.clone());
        save(&env, id, &bill);
        Settled { id, receipt_hash, gateway_ref, amount }.publish(&env);
        Ok(amount)
    }

    /// The agent reports a failed off-chain payment. `retry` returns the bill to `Funded`;
    /// otherwise the bill moves to `Refunding` and supporters can withdraw.
    pub fn fail_payout(env: Env, id: u32, reason: Symbol, retry: bool) -> Result<Status, SettlementError> {
        agent(&env).require_auth();
        let mut bill = load(&env, id)?;
        if bill.status != Status::Locked {
            return Err(SettlementError::WrongStatus);
        }
        bill.status = if retry { Status::Funded } else { Status::Refunding };
        bill.lock_expires = 0;
        save(&env, id, &bill);
        PayoutFailed { id, attempt: bill.attempts, reason, retry }.publish(&env);
        Ok(bill.status)
    }

    /// Anyone can release a lock whose window has passed. The bill returns to `Funded`.
    pub fn expire_lock(env: Env, id: u32) -> Result<Status, SettlementError> {
        let mut bill = load(&env, id)?;
        if bill.status != Status::Locked {
            return Err(SettlementError::WrongStatus);
        }
        if env.ledger().sequence() <= bill.lock_expires {
            return Err(SettlementError::LockActive);
        }
        bill.status = Status::Funded;
        bill.lock_expires = 0;
        save(&env, id, &bill);
        LockExpiredEvent { id, attempt: bill.attempts }.publish(&env);
        Ok(bill.status)
    }

    /// The admin abandons an unlocked bill; supporters can then withdraw.
    pub fn cancel_bill(env: Env, id: u32) -> Result<(), SettlementError> {
        admin(&env).require_auth();
        let mut bill = load(&env, id)?;
        if bill.status != Status::Funding && bill.status != Status::Funded {
            return Err(SettlementError::WrongStatus);
        }
        bill.status = Status::Refunding;
        save(&env, id, &bill);
        Cancelled { id }.publish(&env);
        Ok(())
    }

    /// A supporter withdraws their full share of a `Refunding` bill. Returns the amount.
    pub fn refund(env: Env, donor: Address, id: u32) -> Result<i128, SettlementError> {
        donor.require_auth();
        let mut bill = load(&env, id)?;
        if bill.status != Status::Refunding {
            return Err(SettlementError::WrongStatus);
        }
        let share_key = Key::Share(id, donor.clone());
        let amount: i128 = env.storage().persistent().get(&share_key).unwrap_or(0);
        if amount <= 0 {
            return Err(SettlementError::NothingToRefund);
        }
        send(&env, &env.current_contract_address(), &donor, amount)?;
        env.storage().persistent().set(&share_key, &0i128);
        bill.funded -= amount;
        save(&env, id, &bill);
        Refunded { id, donor, amount }.publish(&env);
        Ok(amount)
    }
}

#[cfg(test)]
mod test;
