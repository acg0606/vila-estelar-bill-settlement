use super::{Settlement, SettlementClient, SettlementError, Status, MAX_LOCK_LEDGERS};
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke},
    token, Address, BytesN, Env, IntoVal, String,
};

struct Fixture {
    env: Env,
    contract: Address,
    asset: Address,
    agent: Address,
    a: Address,
    b: Address,
}

impl Fixture {
    fn new() -> Self {
        let env = Env::default();
        let admin = Address::generate(&env);
        let agent = Address::generate(&env);
        let asset = env.register_stellar_asset_contract_v2(admin.clone()).address();
        let contract = env.register(Settlement, (admin, asset.clone(), agent.clone()));
        let a = Address::generate(&env);
        let b = Address::generate(&env);
        env.mock_all_auths();
        let sac = token::StellarAssetClient::new(&env, &asset);
        sac.mint(&a, &100);
        sac.mint(&b, &100);
        Self { env, contract, asset, agent, a, b }
    }
    fn c(&self) -> SettlementClient<'_> {
        SettlementClient::new(&self.env, &self.contract)
    }
    fn bal(&self, who: &Address) -> i128 {
        token::Client::new(&self.env, &self.asset).balance(who)
    }
    fn doc(&self, n: u8) -> BytesN<32> {
        BytesN::from_array(&self.env, &[n; 32])
    }
    fn register(&self, id: u32, goal: i128) {
        self.c().register_bill(&id, &self.doc(id as u8), &goal, &18_740, &20_261_215);
    }
    fn advance(&self, ledgers: u32) {
        self.env.ledger().with_mut(|l| l.sequence_number += ledgers);
    }
}

#[test]
fn partial_contributions_are_escrowed_then_released_on_settle() {
    let f = Fixture::new();
    let c = f.c();
    f.register(1, 80);
    assert_eq!(c.contribute(&f.a, &1, &30), 30);
    assert_eq!(c.bill(&1).status, Status::Funding);
    assert_eq!((f.bal(&f.a), f.bal(&f.contract)), (70, 30));
    assert_eq!(c.try_contribute(&f.b, &1, &51), Err(Ok(SettlementError::ExceedsRemaining)));
    assert_eq!(c.contribute(&f.b, &1, &50), 80);
    assert_eq!(c.bill(&1).status, Status::Funded);
    assert_eq!(c.share(&1, &f.a), 30);
    assert_eq!(c.try_contribute(&f.b, &1, &1), Err(Ok(SettlementError::WrongStatus)));

    // Nothing leaves escrow until the agent settles with a receipt.
    let expires = c.lock_payout(&1, &10);
    assert_eq!(c.bill(&1).status, Status::Locked);
    assert_eq!(c.bill(&1).attempts, 1);
    assert_eq!(expires, f.env.ledger().sequence() + 10);
    assert_eq!(f.bal(&f.contract), 80);
    let receipt = f.doc(9);
    let r = String::from_str(&f.env, "sandbox-boleto-payment-1");
    assert_eq!(c.settle(&1, &receipt, &r), 80);
    let bill = c.bill(&1);
    assert_eq!(bill.status, Status::Settled);
    assert_eq!(bill.receipt_hash, Some(receipt.clone()));
    assert_eq!(bill.gateway_ref, Some(r.clone()));
    assert_eq!((f.bal(&f.contract), f.bal(&f.agent)), (0, 80));
    // Settlement is final: no second release, no refunds.
    assert_eq!(c.try_settle(&1, &receipt, &r), Err(Ok(SettlementError::WrongStatus)));
    assert_eq!(c.try_refund(&f.a, &1), Err(Ok(SettlementError::WrongStatus)));
}

#[test]
fn failed_payout_can_retry_or_refund_every_supporter() {
    let f = Fixture::new();
    let c = f.c();
    f.register(2, 60);
    c.contribute(&f.a, &2, &20);
    c.contribute(&f.b, &2, &40);
    c.lock_payout(&2, &5);
    assert_eq!(c.fail_payout(&2, &symbol_short!("timeout"), &true), Status::Funded);
    assert_eq!(c.bill(&2).lock_expires, 0);
    c.lock_payout(&2, &5);
    assert_eq!(c.bill(&2).attempts, 2);
    assert_eq!(c.fail_payout(&2, &symbol_short!("rejected"), &false), Status::Refunding);
    assert_eq!(f.bal(&f.contract), 60);
    assert_eq!(c.refund(&f.a, &2), 20);
    assert_eq!(c.try_refund(&f.a, &2), Err(Ok(SettlementError::NothingToRefund)));
    assert_eq!(c.refund(&f.b, &2), 40);
    assert_eq!((f.bal(&f.a), f.bal(&f.b), f.bal(&f.contract)), (100, 100, 0));
    assert_eq!(c.bill(&2).funded, 0);
    assert_eq!(c.try_contribute(&f.a, &2, &1), Err(Ok(SettlementError::WrongStatus)));
}

#[test]
fn stale_locks_expire_and_cannot_be_settled() {
    let f = Fixture::new();
    let c = f.c();
    f.register(3, 10);
    c.contribute(&f.a, &3, &10);
    c.lock_payout(&3, &3);
    assert_eq!(c.try_expire_lock(&3), Err(Ok(SettlementError::LockActive)));
    f.advance(3);
    assert_eq!(c.try_expire_lock(&3), Err(Ok(SettlementError::LockActive)));
    f.advance(1);
    let r = String::from_str(&f.env, "late");
    assert_eq!(c.try_settle(&3, &f.doc(1), &r), Err(Ok(SettlementError::LockExpired)));
    assert_eq!(c.expire_lock(&3), Status::Funded);
    assert_eq!(f.bal(&f.contract), 10);
    // A new attempt succeeds within its own window.
    c.lock_payout(&3, &3);
    assert_eq!(c.settle(&3, &f.doc(1), &r), 10);
    assert_eq!(c.bill(&3).attempts, 2);
}

#[test]
fn input_validation_and_status_guards() {
    let f = Fixture::new();
    let c = f.c();
    for goal in [0, -1] {
        assert_eq!(
            c.try_register_bill(&1, &f.doc(1), &goal, &100, &0),
            Err(Ok(SettlementError::InvalidGoal))
        );
    }
    assert_eq!(c.try_register_bill(&1, &f.doc(1), &5, &0, &0), Err(Ok(SettlementError::InvalidGoal)));
    f.register(1, 50);
    assert_eq!(c.try_register_bill(&1, &f.doc(2), &5, &1, &0), Err(Ok(SettlementError::BillExists)));
    assert_eq!(c.try_bill(&9), Err(Ok(SettlementError::UnknownBill)));
    for amount in [0, -3] {
        assert_eq!(c.try_contribute(&f.a, &1, &amount), Err(Ok(SettlementError::InvalidAmount)));
    }
    // Not funded yet: cannot lock. Windows are bounded.
    assert_eq!(c.try_lock_payout(&1, &5), Err(Ok(SettlementError::WrongStatus)));
    c.contribute(&f.a, &1, &50);
    assert_eq!(c.try_lock_payout(&1, &1), Err(Ok(SettlementError::InvalidWindow)));
    assert_eq!(c.try_lock_payout(&1, &(MAX_LOCK_LEDGERS + 1)), Err(Ok(SettlementError::InvalidWindow)));
    let r = String::from_str(&f.env, "x");
    assert_eq!(c.try_settle(&1, &f.doc(1), &r), Err(Ok(SettlementError::WrongStatus)));
    assert_eq!(c.try_fail_payout(&1, &symbol_short!("x"), &true), Err(Ok(SettlementError::WrongStatus)));
    assert_eq!(c.try_expire_lock(&1), Err(Ok(SettlementError::WrongStatus)));
    assert_eq!(c.try_refund(&f.a, &1), Err(Ok(SettlementError::WrongStatus)));
    // Unfunded donor transfer fails without changing state.
    f.register(4, 500);
    assert_eq!(c.try_contribute(&f.b, &4, &101), Err(Ok(SettlementError::TransferFailed)));
    assert_eq!(c.bill(&4).funded, 0);
    // Cancelling an unlocked bill opens refunds.
    c.cancel_bill(&1);
    assert_eq!(c.refund(&f.a, &1), 50);
}

#[test]
#[should_panic]
fn locking_requires_funded_status_even_for_the_agent() {
    let f = Fixture::new();
    let c = f.c();
    f.register(4, 500);
    c.lock_payout(&4, &5);
}

#[test]
fn roles_are_enforced() {
    let f = Fixture::new();
    let c = f.c();
    f.register(1, 10);
    c.contribute(&f.a, &1, &10);
    // A supporter cannot lock or settle in place of the agent.
    f.env.mock_auths(&[MockAuth {
        address: &f.a,
        invoke: &MockAuthInvoke {
            contract: &f.contract,
            fn_name: "lock_payout",
            args: (1u32, 5u32).into_val(&f.env),
            sub_invokes: &[],
        },
    }]);
    assert!(c.try_lock_payout(&1, &5).is_err());
    // A supporter cannot register bills.
    f.env.mock_auths(&[MockAuth {
        address: &f.a,
        invoke: &MockAuthInvoke {
            contract: &f.contract,
            fn_name: "register_bill",
            args: (2u32, f.doc(2), 5i128, 1i128, 0u32).into_val(&f.env),
            sub_invokes: &[],
        },
    }]);
    assert!(c.try_register_bill(&2, &f.doc(2), &5, &1, &0).is_err());
    // Nobody can contribute on someone else's behalf.
    f.env.mock_auths(&[]);
    assert!(c.try_contribute(&f.b, &1, &1).is_err());
    assert_eq!(c.bill(&1).status, Status::Funded);
    assert_eq!(f.bal(&f.contract), 10);
}
