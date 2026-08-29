const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

describe("ChainlinkParametricInsurance Protocol - Advanced & Edge Cases", function () {
  let linkToken;
  let mockOracle;
  let mockPriceFeed;
  let insurance;

  let owner, lp1, lp2, user1, user2, user3;

  const JOB_ID = ethers.encodeBytes32String("flight-delay-job-v1");
  const ORACLE_FEE = ethers.parseEther("0.1");
  const INITIAL_ETH_USD = 200000000000n; // $2,000.00 (8 decimals)

  beforeEach(async function () {
    [owner, lp1, lp2, user1, user2, user3] = await ethers.getSigners();

    const MockLinkToken = await ethers.getContractFactory("MockLinkToken");
    linkToken = await MockLinkToken.deploy();
    await linkToken.waitForDeployment();

    const MockOracle = await ethers.getContractFactory("MockChainlinkOracle");
    mockOracle = await MockOracle.deploy(await linkToken.getAddress());
    await mockOracle.waitForDeployment();

    const MockV3Aggregator = await ethers.getContractFactory("MockV3Aggregator");
    mockPriceFeed = await MockV3Aggregator.deploy(8, INITIAL_ETH_USD, "ETH / USD");
    await mockPriceFeed.waitForDeployment();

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

    await linkToken.transfer(await insurance.getAddress(), ethers.parseEther("100"));
    await insurance.connect(lp1).depositLiquidity({ value: ethers.parseEther("50") });
  });

  it("should handle multiple concurrent policies and selective fulfillments accurately", async function () {
    const depTime = (await time.latest()) + 3600;

    // Policy 1: User 1 -> LH100 (Threshold 60 mins, Payout 5 ETH)
    await insurance.connect(user1).purchasePolicy("LH100", depTime, 60, ethers.parseEther("5"), false, 0, {
      value: ethers.parseEther("0.25"),
    });

    // Policy 2: User 2 -> AF200 (Threshold 120 mins, Payout 10 ETH)
    await insurance.connect(user2).purchasePolicy("AF200", depTime, 120, ethers.parseEther("10"), false, 0, {
      value: ethers.parseEther("0.5"),
    });

    // Policy 3: User 3 -> BA300 (Threshold 45 mins, Payout 8 ETH)
    await insurance.connect(user3).purchasePolicy("BA300", depTime, 45, ethers.parseEther("8"), false, 0, {
      value: ethers.parseEther("0.4"),
    });

    expect(await insurance.reservedLiquidity()).to.equal(ethers.parseEther("23"));
    expect(await insurance.getActivePolicyCount()).to.equal(3n);

    // Fast forward
    await time.increaseTo(depTime + 10);

    // Request settlements
    await insurance.requestPolicySettlement(1);
    await insurance.requestPolicySettlement(2);
    await insurance.requestPolicySettlement(3);

    const p1 = await insurance.getPolicy(1);
    const p2 = await insurance.getPolicy(2);
    const p3 = await insurance.getPolicy(3);

    // Fulfill p1 (LH100 delayed 90 mins -> >= 60 -> Approved)
    const user1BalBefore = await ethers.provider.getBalance(user1.address);
    await mockOracle.fulfillOracleRequestUint256(p1.oracleRequestId, 90);
    const user1BalAfter = await ethers.provider.getBalance(user1.address);
    expect(user1BalAfter - user1BalBefore).to.equal(ethers.parseEther("5"));

    // Fulfill p2 (AF200 delayed 30 mins -> < 120 -> Denied)
    const user2BalBefore = await ethers.provider.getBalance(user2.address);
    await mockOracle.fulfillOracleRequestUint256(p2.oracleRequestId, 30);
    const user2BalAfter = await ethers.provider.getBalance(user2.address);
    expect(user2BalAfter).to.equal(user2BalBefore);

    // Fulfill p3 (BA300 delayed 50 mins -> >= 45 -> Approved)
    const user3BalBefore = await ethers.provider.getBalance(user3.address);
    await mockOracle.fulfillOracleRequestUint256(p3.oracleRequestId, 50);
    const user3BalAfter = await ethers.provider.getBalance(user3.address);
    expect(user3BalAfter - user3BalBefore).to.equal(ethers.parseEther("8"));

    // All active policies removed
    expect(await insurance.getActivePolicyCount()).to.equal(0n);
    expect(await insurance.reservedLiquidity()).to.equal(0n);
  });

  it("should handle keeper automated batch upkeep for multiple flights", async function () {
    const depTime = (await time.latest()) + 3600;

    await insurance.connect(user1).purchasePolicy("AA10", depTime, 60, ethers.parseEther("2"), false, 0, {
      value: ethers.parseEther("0.1"),
    });
    await insurance.connect(user2).purchasePolicy("UA20", depTime, 60, ethers.parseEther("3"), false, 0, {
      value: ethers.parseEther("0.15"),
    });

    await time.increaseTo(depTime + 10);

    const [needed, performData] = await insurance.checkUpkeep("0x");
    expect(needed).to.equal(true);

    await insurance.performUpkeep(performData);

    const p1 = await insurance.getPolicy(1);
    const p2 = await insurance.getPolicy(2);
    expect(p1.status).to.equal(1n); // CheckingOracle
    expect(p2.status).to.equal(1n); // CheckingOracle
  });

  it("should allow direct ETH deposits to totalLiquidity via receive()", async function () {
    const totalBefore = await insurance.totalLiquidity();
    await lp1.sendTransaction({
      to: await insurance.getAddress(),
      value: ethers.parseEther("5"),
    });
    expect(await insurance.totalLiquidity()).to.equal(totalBefore + ethers.parseEther("5"));
  });

  it("should return empty list when no active policies exist", async function () {
    const activeIds = await insurance.getActivePolicyIds();
    expect(activeIds.length).to.equal(0);
  });
});
