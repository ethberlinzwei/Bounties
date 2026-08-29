const { ethers } = require("hardhat");

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("Deploying SKALE Full-Stack Contracts with account:", deployer.address);

  const L1_CHAIN_ID = 1;
  const SKALE_CHAIN_ID = 1337;

  // 1. Deploy SkaleFileStorage
  console.log("\n1. Deploying SkaleFileStorage...");
  const SkaleFileStorage = await ethers.getContractFactory("SkaleFileStorage");
  const fileStorage = await SkaleFileStorage.deploy();
  await fileStorage.waitForDeployment();
  console.log("  SkaleFileStorage deployed to:", await fileStorage.getAddress());

  // 2. Deploy SkaleMessageBridge
  console.log("\n2. Deploying SkaleMessageBridge...");
  const SkaleMessageBridge = await ethers.getContractFactory("SkaleMessageBridge");
  const messageBridge = await SkaleMessageBridge.deploy(
    SKALE_CHAIN_ID,
    [deployer.address],
    1
  );
  await messageBridge.waitForDeployment();
  console.log("  SkaleMessageBridge deployed to:", await messageBridge.getAddress());

  // 3. Deploy SkaleTokenBridge
  console.log("\n3. Deploying SkaleTokenBridge...");
  const SkaleTokenBridge = await ethers.getContractFactory("SkaleTokenBridge");
  const tokenBridge = await SkaleTokenBridge.deploy(
    await messageBridge.getAddress(),
    SKALE_CHAIN_ID
  );
  await tokenBridge.waitForDeployment();
  console.log("  SkaleTokenBridge deployed to:", await tokenBridge.getAddress());

  // 4. Deploy SkaleScalableDApp
  console.log("\n4. Deploying SkaleScalableDApp...");
  const SkaleScalableDApp = await ethers.getContractFactory("SkaleScalableDApp");
  const scalableDApp = await SkaleScalableDApp.deploy(
    await fileStorage.getAddress(),
    await messageBridge.getAddress(),
    L1_CHAIN_ID
  );
  await scalableDApp.waitForDeployment();
  console.log("  SkaleScalableDApp deployed to:", await scalableDApp.getAddress());

  console.log("\n Deployment complete!");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
