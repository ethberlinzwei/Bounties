const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

describe("ChainlinkParametricInsurance Protocol", function () {
  let linkToken;
  let mockOracle;
  let mockPriceFeed;
  let insurance;

  let owner, lp1, lp2, user1, user2, oracleNode, attacker;

  const JOB_ID = ethers.encodeBytes32String("flight-delay-job-v1");
  const ORACLE_FEE = ethers.parseEther("0.1"); // 0.1 LINK
  const INITIAL_ETH_USD = 250000000000n; // $2,500.00 (8 decimals)

  beforeEach(async function () {
    [owner, lp1, lp2, user1, user2, oracleNode, attacker] = await ethers.getSigners();

    // 1. Deploy Mock LINK Token
    const MockLinkToken = await ethers.getContractFactory("MockLinkToken");
    linkToken = await MockLinkToken.deploy();
    await linkToken.waitForDeployment();

    // 2. Deploy Mock Chainlink Oracle
    const MockOracle = await ethers.getContractFactory("MockChainlinkOracle");
    mockOracle = await MockOracle.deploy(await linkToken.getAddress());
    await mockOracle.waitForDeployment();

    // 3. Deploy Mock ETH/USD Price Feed (8 decimals)
    const MockV3Aggregator = await ethers.getContractFactory("MockV3Aggregator");
    mockPriceFeed = await MockV3Aggregator.deploy(8, INITIAL_ETH_USD, "ETH / USD");
    await mockPriceFeed.waitForDeployment();

    // 4. Deploy ChainlinkParametricInsurance
    const ChainlinkParametricInsurance = await ethers.getContractFactory(
      "ChainlinkParametricInsurance"
    );
    insurance = await ChainlinkParametricInsurance.deploy(
      await linkToken.getAddress(),
      await mockOracle.getAddress(),
      JOB_ID,
      ORACLE_FEE,
      await mockPriceFeed.getAddress()
    );
    await insurance.waitForDeployment();

    // Fund insurance contract with LINK for oracle queries
    await linkToken.transfer(await insurance.getAddress(), ethers.parseEther("100"));
  });

  describe("Deployment & Configuration", function () {
    it("should initialize with correct contract addresses and configurations", async function () {
      expect(await insurance.getChainlinkToken()).to.equal(await linkToken.getAddress());
      expect(await insurance.getChainlinkOracle()).to.equal(await mockOracle.getAddress());
      expect(await insurance.jobId()).to.equal(JOB_ID);
      expect(await insurance.oracleFee()).to.equal(ORACLE_FEE);
      expect(await insurance.ethUsdPriceFeed()).to.equal(await mockPriceFeed.getAddress());
      expect(await insurance.owner()).to.equal(owner.address);
      expect(await insurance.totalLiquidity()).to.equal(0n);
      expect(await insurance.reservedLiquidity()).to.equal(0n);
    });

    it("should revert if initialized with zero addresses", async function () {
      const Factory = await ethers.getContractFactory("ChainlinkParametricInsurance");
      await expect(
        Factory.deploy(
          ethers.ZeroAddress,
          await mockOracle.getAddress(),
          JOB_ID,
          ORACLE_FEE,
          await mockPriceFeed.getAddress()
        )
      ).to.be.revertedWithCustomError(insurance, "InvalidConfiguration");
    });
  });

  describe("Underwriting Liquidity Pool", function () {
    it("should allow LPs to deposit ETH and receive proportional shares", async function () {
      const depositAmount = ethers.parseEther("10");

      await expect(insurance.connect(lp1).depositLiquidity({ value: depositAmount }))
        .to.emit(insurance, "LiquidityDeposited")
        .withArgs(lp1.address, depositAmount, depositAmount);

      expect(await insurance.totalLiquidity()).to.equal(depositAmount);
      expect(await insurance.totalShares()).to.equal(depositAmount);
      expect(await insurance.lpShares(lp1.address)).to.equal(depositAmount);
      expect(await insurance.getAvailableLiquidity()).to.equal(depositAmount);
    });

    it("should correctly calculate shares for multiple LPs", async function () {
      await insurance.connect(lp1).depositLiquidity({ value: ethers.parseEther("10") });
      await insurance.connect(lp2).depositLiquidity({ value: ethers.parseEther("5") });

      expect(await insurance.totalLiquidity()).to.equal(ethers.parseEther("15"));
      expect(await insurance.lpShares(lp1.address)).to.equal(ethers.parseEther("10"));
      expect(await insurance.lpShares(lp2.address)).to.equal(ethers.parseEther("5"));
    });

    it("should allow LPs to withdraw unreserved liquidity", async function () {
      await insurance.connect(lp1).depositLiquidity({ value: ethers.parseEther("10") });

      const balBefore = await ethers.provider.getBalance(lp1.address);
      const tx = await insurance.connect(lp1).withdrawLiquidity(ethers.parseEther("4"));
      const receipt = await tx.wait();
      const gasSpent = receipt.gasUsed * receipt.gasPrice;

      const balAfter = await ethers.provider.getBalance(lp1.address);
      expect(balAfter + gasSpent - balBefore).to.equal(ethers.parseEther("4"));
      expect(await insurance.totalLiquidity()).to.equal(ethers.parseEther("6"));
      expect(await insurance.lpShares(lp1.address)).to.equal(ethers.parseEther("6"));
    });

    it("should prevent withdrawing reserved liquidity", async function () {
      await insurance.connect(lp1).depositLiquidity({ value: ethers.parseEther("10") });

      // Create policy reserving 8 ETH
      const departureTime = (await time.latest()) + 3600;
      await insurance.connect(user1).purchasePolicy(
        "LH1829",
        departureTime,
        120,
        ethers.parseEther("8"),
        false,
        0,
        { value: ethers.parseEther("0.4") }
      );

      // Available liquidity = 10 + 0.4 - 8 = 2.4 ETH
      expect(await insurance.getAvailableLiquidity()).to.equal(ethers.parseEther("2.4"));

      // LP attempts to withdraw 5 ETH -> should revert due to reserve lock
      await expect(
        insurance.connect(lp1).withdrawLiquidity(ethers.parseEther("5"))
      ).to.be.revertedWithCustomError(insurance, "InsufficientVaultLiquidity");
    });
  });

  describe("Policy Purchasing & Management", function () {
    let departureTime;

    beforeEach(async function () {
      await insurance.connect(lp1).depositLiquidity({ value: ethers.parseEther("20") });
      departureTime = (await time.latest()) + 7200; // 2 hours from now
    });

    it("should purchase policy successfully and reserve payout capacity", async function () {
      const maxPayout = ethers.parseEther("2");
      const premium = ethers.parseEther("0.1"); // 5% of 2 ETH

      await expect(
        insurance.connect(user1).purchasePolicy(
          "AF450",
          departureTime,
          120, // 2 hours threshold
          maxPayout,
          false,
          0,
          { value: premium }
        )
      )
        .to.emit(insurance, "PolicyCreated")
        .withArgs(1, user1.address, "AF450", departureTime, 120, premium, maxPayout, false, 0);

      const policy = await insurance.getPolicy(1);
      expect(policy.id).to.equal(1n);
      expect(policy.holder).to.equal(user1.address);
      expect(policy.flightCode).to.equal("AF450");
      expect(policy.delayThresholdMinutes).to.equal(120n);
      expect(policy.maxPayoutWei).to.equal(maxPayout);
      expect(policy.status).to.equal(0n); // Active

      expect(await insurance.reservedLiquidity()).to.equal(maxPayout);
      expect(await insurance.getActivePolicyCount()).to.equal(1n);
    });

    it("should revert policy purchase if departure timestamp is in the past", async function () {
      const pastTime = (await time.latest()) - 100;
      await expect(
        insurance.connect(user1).purchasePolicy(
          "AF450",
          pastTime,
          120,
          ethers.parseEther("2"),
          false,
          0,
          { value: ethers.parseEther("0.1") }
        )
      ).to.be.revertedWithCustomError(insurance, "FlightAlreadyDeparted");
    });

    it("should revert if premium is insufficient", async function () {
      await expect(
        insurance.connect(user1).purchasePolicy(
          "AF450",
          departureTime,
          120,
          ethers.parseEther("2"),
          false,
          0,
          { value: ethers.parseEther("0.01") } // Needs 0.1 ETH
        )
      ).to.be.revertedWithCustomError(insurance, "InsufficientPayment");
    });

    it("should allow policyholder to cancel policy before departure and receive 90% refund", async function () {
      const maxPayout = ethers.parseEther("2");
      const premium = ethers.parseEther("0.1");

      await insurance.connect(user1).purchasePolicy(
        "BA112",
        departureTime,
        120,
        maxPayout,
        false,
        0,
        { value: premium }
      );

      const balBefore = await ethers.provider.getBalance(user1.address);
      const tx = await insurance.connect(user1).cancelPolicy(1);
      const receipt = await tx.wait();
      const gasSpent = receipt.gasUsed * receipt.gasPrice;
      const balAfter = await ethers.provider.getBalance(user1.address);

      const expectedRefund = ethers.parseEther("0.09"); // 90% of 0.1 ETH
      expect(balAfter + gasSpent - balBefore).to.equal(expectedRefund);

      const policy = await insurance.getPolicy(1);
      expect(policy.status).to.equal(4n); // Cancelled
      expect(await insurance.reservedLiquidity()).to.equal(0n);
      expect(await insurance.getActivePolicyCount()).to.equal(0n);
    });

    it("should revert cancellation by unauthorized account", async function () {
      await insurance.connect(user1).purchasePolicy(
        "BA112",
        departureTime,
        120,
        ethers.parseEther("2"),
        false,
        0,
        { value: ethers.parseEther("0.1") }
      );

      await expect(
        insurance.connect(attacker).cancelPolicy(1)
      ).to.be.revertedWithCustomError(insurance, "UnauthorizedHolder");
    });
  });

  describe("End-to-End Chainlink Oracle Lifecycle & Automated Action", function () {
    let departureTime;
    const maxPayout = ethers.parseEther("2");
    const premium = ethers.parseEther("0.1");

    beforeEach(async function () {
      await insurance.connect(lp1).depositLiquidity({ value: ethers.parseEther("20") });
      departureTime = (await time.latest()) + 3600;

      await insurance.connect(user1).purchasePolicy(
        "UA890",
        departureTime,
        120, // 2 hours delay required for payout
        maxPayout,
        false,
        0,
        { value: premium }
      );
    });

    it("should prevent requesting oracle settlement before departure timestamp", async function () {
      await expect(
        insurance.connect(user1).requestPolicySettlement(1)
      ).to.be.revertedWithCustomError(insurance, "FlightNotDeparted");
    });

    it("should send Chainlink request, deduct LINK, emit event and update state", async function () {
      await time.increaseTo(departureTime + 10);

      const linkBalBefore = await linkToken.balanceOf(await insurance.getAddress());

      const tx = await insurance.connect(user1).requestPolicySettlement(1);
      const receipt = await tx.wait();

      const linkBalAfter = await linkToken.balanceOf(await insurance.getAddress());
      expect(linkBalBefore - linkBalAfter).to.equal(ORACLE_FEE);

      const policy = await insurance.getPolicy(1);
      expect(policy.status).to.equal(1n); // CheckingOracle
      expect(policy.oracleRequestId).to.not.equal(ethers.ZeroHash);

      // Verify Oracle received the request
      const oracleReq = await mockOracle.requests(policy.oracleRequestId);
      expect(oracleReq.callbackAddress).to.equal(await insurance.getAddress());
      expect(oracleReq.fulfilled).to.equal(false);
    });

    it("should disburse instant payout to policyholder when oracle reports delay >= threshold (Claim Approved)", async function () {
      await time.increaseTo(departureTime + 10);

      const reqTx = await insurance.connect(user1).requestPolicySettlement(1);
      const reqReceipt = await reqTx.wait();

      const policyBefore = await insurance.getPolicy(1);
      const requestId = policyBefore.oracleRequestId;

      const userBalBefore = await ethers.provider.getBalance(user1.address);
      const vaultTotalBefore = await insurance.totalLiquidity();

      // Oracle fulfills with 180 minutes delay (>= 120 threshold)
      await expect(mockOracle.fulfillOracleRequestUint256(requestId, 180))
        .to.emit(insurance, "PolicyPayoutDisbursed")
        .withArgs(1, user1.address, maxPayout, 180);

      const userBalAfter = await ethers.provider.getBalance(user1.address);
      expect(userBalAfter - userBalBefore).to.equal(maxPayout);

      const policyAfter = await insurance.getPolicy(1);
      expect(policyAfter.status).to.equal(2n); // ClaimApproved
      expect(policyAfter.delayMinutesReported).to.equal(180n);
      expect(policyAfter.resolvedAt).to.be.gt(0n);

      expect(await insurance.reservedLiquidity()).to.equal(0n);
      expect(await insurance.totalLiquidity()).to.equal(vaultTotalBefore - maxPayout);
      expect(await insurance.getActivePolicyCount()).to.equal(0n);
    });

    it("should deny claim and return reserved liquidity to LP vault when delay < threshold (Claim Denied)", async function () {
      await time.increaseTo(departureTime + 10);

      await insurance.connect(user1).requestPolicySettlement(1);
      const policyBefore = await insurance.getPolicy(1);
      const requestId = policyBefore.oracleRequestId;

      const userBalBefore = await ethers.provider.getBalance(user1.address);
      const vaultTotalBefore = await insurance.totalLiquidity();

      // Oracle fulfills with 15 minutes delay (< 120 threshold)
      await expect(mockOracle.fulfillOracleRequestUint256(requestId, 15))
        .to.emit(insurance, "PolicyResolvedNoPayout")
        .withArgs(1, user1.address, 15);

      const userBalAfter = await ethers.provider.getBalance(user1.address);
      expect(userBalAfter).to.equal(userBalBefore); // No payout disbursed

      const policyAfter = await insurance.getPolicy(1);
      expect(policyAfter.status).to.equal(3n); // ClaimDenied
      expect(policyAfter.delayMinutesReported).to.equal(15n);

      expect(await insurance.reservedLiquidity()).to.equal(0n);
      expect(await insurance.totalLiquidity()).to.equal(vaultTotalBefore); // Vault keeps premium
      expect(await insurance.getActivePolicyCount()).to.equal(0n);
    });

    it("should revert unauthorized oracle callback attempts", async function () {
      await time.increaseTo(departureTime + 10);
      await insurance.connect(user1).requestPolicySettlement(1);
      const policy = await insurance.getPolicy(1);

      await expect(
        insurance.connect(attacker).fulfillFlightStatus(policy.oracleRequestId, 200)
      ).to.be.revertedWithCustomError(insurance, "UnauthorizedOracleCallback");
    });
  });

  describe("Dynamic Chainlink Price Feed Integration", function () {
    let departureTime;

    beforeEach(async function () {
      await insurance.connect(lp1).depositLiquidity({ value: ethers.parseEther("20") });
      departureTime = (await time.latest()) + 3600;
    });

    it("should dynamically calculate ETH payout from USD target price feed at settlement", async function () {
      // Policy target: $500 USD payout (500 * 10^8)
      // Max payout cap: 1 ETH
      // Current ETH/USD: $2,500.00
      // Expected payout = $500 / $2500 = 0.2 ETH
      const usdTarget = 50000000000n; // $500 (8 decimals)
      const maxPayoutCap = ethers.parseEther("1");
      const premium = ethers.parseEther("0.05");

      await insurance.connect(user1).purchasePolicy(
        "DL404",
        departureTime,
        60,
        maxPayoutCap,
        true, // isUsdDenominated
        usdTarget,
        { value: premium }
      );

      await time.increaseTo(departureTime + 10);
      await insurance.connect(user1).requestPolicySettlement(1);

      const policy = await insurance.getPolicy(1);
      const userBalBefore = await ethers.provider.getBalance(user1.address);

      // Oracle confirms 90 min delay
      await mockOracle.fulfillOracleRequestUint256(policy.oracleRequestId, 90);

      const userBalAfter = await ethers.provider.getBalance(user1.address);
      const expectedPayout = ethers.parseEther("0.2"); // 0.2 ETH exactly

      expect(userBalAfter - userBalBefore).to.equal(expectedPayout);
    });

    it("should update dynamic payout if ETH price changes before settlement", async function () {
      // ETH drops to $1,000 USD -> $500 payout becomes 0.5 ETH
      await mockPriceFeed.updateAnswer(100000000000n); // $1,000.00 (8 decimals)

      const usdTarget = 50000000000n; // $500
      const maxPayoutCap = ethers.parseEther("2");
      const premium = ethers.parseEther("0.1");

      await insurance.connect(user1).purchasePolicy(
        "DL999",
        departureTime,
        60,
        maxPayoutCap,
        true,
        usdTarget,
        { value: premium }
      );

      await time.increaseTo(departureTime + 10);
      await insurance.connect(user1).requestPolicySettlement(1);
      const policy = await insurance.getPolicy(1);

      const userBalBefore = await ethers.provider.getBalance(user1.address);
      await mockOracle.fulfillOracleRequestUint256(policy.oracleRequestId, 100);
      const userBalAfter = await ethers.provider.getBalance(user1.address);

      expect(userBalAfter - userBalBefore).to.equal(ethers.parseEther("0.5"));
    });

    it("should revert if price feed is stale", async function () {
      await insurance.setPriceFeedMaxAge(60); // 1 minute max age
      await time.increase(100); // 100 seconds pass

      await expect(
        insurance.getLatestEthUsdPrice()
      ).to.be.revertedWithCustomError(insurance, "StalePriceFeedData");
    });
  });

  describe("Chainlink Automation / Keepers", function () {
    let departureTime1, departureTime2;

    beforeEach(async function () {
      await insurance.connect(lp1).depositLiquidity({ value: ethers.parseEther("20") });
      departureTime1 = (await time.latest()) + 1800; // 30 mins
      departureTime2 = (await time.latest()) + 7200; // 2 hours

      await insurance.connect(user1).purchasePolicy(
        "FLIGHT-1",
        departureTime1,
        60,
        ethers.parseEther("1"),
        false,
        0,
        { value: ethers.parseEther("0.05") }
      );

      await insurance.connect(user2).purchasePolicy(
        "FLIGHT-2",
        departureTime2,
        60,
        ethers.parseEther("1"),
        false,
        0,
        { value: ethers.parseEther("0.05") }
      );
    });

    it("should return upkeepNeeded = false when no flights have departed", async function () {
      const [upkeepNeeded] = await insurance.checkUpkeep("0x");
      expect(upkeepNeeded).to.equal(false);
    });

    it("should detect ready flights in checkUpkeep and trigger oracle queries via performUpkeep", async function () {
      // Advance time past flight 1 departure
      await time.increaseTo(departureTime1 + 10);

      const [upkeepNeeded, performData] = await insurance.checkUpkeep("0x");
      expect(upkeepNeeded).to.equal(true);

      const decodedPolicyIds = ethers.AbiCoder.defaultAbiCoder().decode(["uint256[]"], performData)[0];
      expect(decodedPolicyIds.length).to.equal(1);
      expect(decodedPolicyIds[0]).to.equal(1n);

      // Perform upkeep
      await expect(insurance.performUpkeep(performData))
        .to.emit(insurance, "FlightStatusRequested")
        .withArgs(1n, (val) => val !== ethers.ZeroHash, "FLIGHT-1", departureTime1);

      const policy = await insurance.getPolicy(1);
      expect(policy.status).to.equal(1n); // CheckingOracle
    });
  });

  describe("Admin & Security Controls", function () {
    it("should allow owner to update oracle configuration and price feed", async function () {
      const newJobId = ethers.encodeBytes32String("new-job-id");
      const newFee = ethers.parseEther("0.2");

      await expect(
        insurance.connect(owner).updateOracleConfig(user2.address, newJobId, newFee)
      )
        .to.emit(insurance, "OracleConfigUpdated")
        .withArgs(user2.address, newJobId, newFee);

      expect(await insurance.getChainlinkOracle()).to.equal(user2.address);
      expect(await insurance.jobId()).to.equal(newJobId);
      expect(await insurance.oracleFee()).to.equal(newFee);
    });

    it("should allow owner to pause and unpause contract", async function () {
      await insurance.connect(owner).pause();
      expect(await insurance.paused()).to.equal(true);

      await expect(
        insurance.connect(lp1).depositLiquidity({ value: ethers.parseEther("1") })
      ).to.be.revertedWithCustomError(insurance, "EnforcedPause");

      await insurance.connect(owner).unpause();
      expect(await insurance.paused()).to.equal(false);
    });

    it("should allow owner to withdraw unused LINK tokens", async function () {
      const linkAmount = ethers.parseEther("5");
      await insurance.connect(owner).withdrawLink(owner.address, linkAmount);
      expect(await linkToken.balanceOf(owner.address)).to.be.gte(linkAmount);
    });

    it("should revert admin functions called by non-owner", async function () {
      await expect(
        insurance.connect(attacker).pause()
      ).to.be.revertedWithCustomError(insurance, "OwnableUnauthorizedAccount");
    });
  });
});
