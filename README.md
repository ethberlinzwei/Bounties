# NexusParametric: Chainlink-Connected Parametric Insurance Protocol

A decentralized, connected smart contract platform for parametric insurance powered by **Chainlink Any API (Oracles)**, **Chainlink Data Feeds (Price Oracles)**, and **Chainlink Automation (Keepers)**.

Implemented for the [ETHBerlin Zwei Bounties - Issue #6](https://github.com/ethberlinzwei/Bounties/issues/6): *"Chainlink - Connect your Dapp to real world data"*.

---

## 🌟 Overview & Architecture

Smart contracts need secure, decentralized access to real-world flight and weather telemetry to automate payouts without trusted intermediaries or manual claims filing. **NexusParametric** connects on-chain policy escrows to live aviation and weather APIs via Chainlink.

```
+------------------+         +-------------------------------+         +-----------------------+
|  Policy Holder   | ------> |  ChainlinkParametricInsurance | <-----> |   Underwriting Vault  |
+------------------+         +-------------------------------+         |      (ETH Pool)       |
                                  |                     ^              +-----------------------+
                1. Request Data   |                     | 2. Fulfill & Action
                                  v                     |
                      +---------------------+           |
                      |  Chainlink Oracle   | ----------+
                      |   (Flight Telemetry)|
                      +---------------------+
                                  |
                                  v
                      +---------------------+
                      | Chainlink Price Feed| (ETH/USD Dynamic Conversion)
                      +---------------------+
```

### Core Features
1. **Chainlink Client (Request & Receive Oracle Data)**:
   - Integrates `ChainlinkClient` to format and dispatch asynchronous oracle requests (`buildChainlinkRequest`, `sendChainlinkRequest`) with LINK token payment.
   - Enforces cryptographic callback verification via `recordChainlinkFulfillment`.
2. **Automated Action on Oracle Data**:
   - **Claim Approved (`delay >= threshold`)**: Automatically disburses instant ETH or USD-pegged payouts to policyholders without human intervention.
   - **Claim Denied (`delay < threshold`)**: Unlocks reserved underwriting capacity back to the liquidity pool, rewarding LPs with policy premiums.
3. **Chainlink Data Feeds (`AggregatorV3Interface`)**:
   - Live ETH/USD price conversion ensuring exact USD-denominated policy guarantees with staleness validation and heartbeat checks.
4. **Chainlink Automation / Keepers (`AutomationCompatibleInterface`)**:
   - `checkUpkeep` continuously detects ready flights post-departure; `performUpkeep` executes oracle queries automatically in batches.
5. **Underwriting Liquidity Pool**:
   - Proportional share-based vault allowing liquidity providers to deposit ETH and earn premium yields while guaranteeing protocol solvency.

---

## 📁 Repository Structure

```
├── contracts/
│   ├── ChainlinkParametricInsurance.sol   # Main protocol contract
│   ├── chainlink/
│   │   ├── Chainlink.sol                  # CBOR / Request serialization
│   │   └── ChainlinkClient.sol            # Oracle dispatch & fulfillment verification
│   ├── interfaces/
│   │   ├── AggregatorV3Interface.sol      # Chainlink Price Feed interface
│   │   ├── AutomationCompatibleInterface.sol # Chainlink Automation Keepers interface
│   │   └── LinkTokenInterface.sol         # LINK token interface
│   └── mocks/
│       ├── MockChainlinkOracle.sol        # Authentic mock oracle node
│       ├── MockLinkToken.sol              # ERC677 LINK token
│       └── MockV3Aggregator.sol           # Chainlink Price Feed mock
├── scripts/
│   └── deploy.js                          # Protocol deployment script
├── test/
│   ├── ChainlinkParametricInsurance.test.js          # Core test suite
│   └── ChainlinkParametricInsurance.advanced.test.js # Multi-policy & fuzz tests
├── hardhat.config.js
└── package.json
```

---

## 🚀 Quick Start & Verification

### Prerequisites
- Node.js (v18+)
- npm

### Installation
```bash
npm install
```

### Compile Smart Contracts
```bash
npx hardhat compile
```

### Run Full Test Suite
```bash
npx hardhat test
```

### Deploy
```bash
npx hardhat run scripts/deploy.js
```

---

## ⚖️ Payout Routing
- **EVM (Base/Arbitrum/Polygon/ETH):** `0xF46C9F6d70C50BF81ef3588AB523a90a594a2F89`
- **Stellar:** `GCL6OXAMLD75BMTINA6EMRUDWK5THQUSHMYNLSNBCJAPZJHNYJTUNIBC`
