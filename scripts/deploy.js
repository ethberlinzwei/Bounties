const { ethers } = require("hardhat");

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("Deploying Chainlink Parametric Insurance with account:", deployer.address);

  // 1. Deploy Mock LINK
  const MockLinkToken = await ethers.getContractFactory("MockLinkToken");
  const linkToken = await MockLinkToken.deploy();
  await linkToken.waitForDeployment();
  console.log("MockLinkToken deployed to:", await linkToken.getAddress());

  // 2. Deploy Mock Oracle
  const MockOracle = await ethers.getContractFactory("MockChainlinkOracle");
  const mockOracle = await MockOracle.deploy(await linkToken.getAddress());
  await mockOracle.waitForDeployment();
  console.log("MockChainlinkOracle deployed to:", await mockOracle.getAddress());

  // 3. Deploy Mock ETH/USD Price Feed ($2,500 with 8 decimals)
  const MockV3Aggregator = await ethers.getContractFactory("MockV3Aggregator");
  const mockPriceFeed = await MockV3Aggregator.deploy(8, 250000000000n, "ETH / USD");
  await mockPriceFeed.waitForDeployment();
  console.log("MockV3Aggregator (ETH/USD) deployed to:", await mockPriceFeed.getAddress());

  // 4. Deploy Insurance Protocol
  const jobId = ethers.encodeBytes32String("flight-delay-job-v1");
  const oracleFee = ethers.parseEther("0.1");

  const ChainlinkParametricInsurance = await ethers.getContractFactory(
    "ChainlinkParametricInsurance"
  );
  const insurance = await ChainlinkParametricInsurance.deploy(
    await linkToken.getAddress(),
    await mockOracle.getAddress(),
    jobId,
    oracleFee,
    await mockPriceFeed.getAddress()
  );
  await insurance.waitForDeployment();
  console.log("ChainlinkParametricInsurance deployed to:", await insurance.getAddress());

  // Fund contract with LINK
  await linkToken.transfer(await insurance.getAddress(), ethers.parseEther("50"));
  console.log("Funded insurance contract with 50 LINK tokens for oracle queries.");
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
