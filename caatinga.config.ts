import { defineConfig } from "@caatinga/core";

// Vila Estelar · Bill Settlement. Same layout as the upstream lifeline-stellar config
// (https://github.com/acg0606/lifeline-stellar), with one escrow contract.
export default defineConfig({
  project: "vila-estelar-bill-settlement",
  defaultNetwork: "testnet",
  contracts: {
    settlement: {
      path: "./contracts/settlement",
      wasm: "./contracts/settlement/target/wasm32v1-none/release/settlement.wasm",
      deployArgs: {
        admin: process.env.SETTLEMENT_ADMIN || "${source.address}",
        // Native XLM Stellar Asset Contract on Stellar Testnet
        // (`stellar contract id asset --asset native --network testnet`).
        asset: process.env.SETTLEMENT_ASSET || "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
        // Payout agent: the only account that can lock, settle or fail a payout.
        agent: process.env.SETTLEMENT_AGENT || "${source.address}"
      }
    }
  },
  networks: {
    testnet: {
      rpcUrl: "https://soroban-testnet.stellar.org",
      networkPassphrase: "Test SDF Network ; September 2015"
    }
  }
});
