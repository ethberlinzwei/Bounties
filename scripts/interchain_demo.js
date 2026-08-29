const { ethers } = require("hardhat");

async function main() {
  console.log("=== SKALE Full-Stack Stack Demo ===");
  const [deployer, creator, buyer] = await ethers.getSigners();

  const L1_CHAIN_ID = 1;
  const SKALE_CHAIN_ID = 1337;

  // Deploy File Storage
  const SkaleFileStorage = await ethers.getContractFactory("SkaleFileStorage");
  const fileStorage = await SkaleFileStorage.deploy();
  await fileStorage.waitForDeployment();
  console.log("✔ SkaleFileStorage deployed:", await fileStorage.getAddress());

  // Deploy Message Bridge
  const SkaleMessageBridge = await ethers.getContractFactory("SkaleMessageBridge");
  const messageBridge = await SkaleMessageBridge.deploy(
    SKALE_CHAIN_ID,
    [deployer.address],
    1
  );
  await messageBridge.waitForDeployment();
  console.log("✔ SkaleMessageBridge deployed:", await messageBridge.getAddress());

  // Deploy DApp
  const SkaleScalableDApp = await ethers.getContractFactory("SkaleScalableDApp");
  const dApp = await SkaleScalableDApp.deploy(
    await fileStorage.getAddress(),
    await messageBridge.getAddress(),
    L1_CHAIN_ID
  );
  await dApp.waitForDeployment();
  console.log("✔ SkaleScalableDApp deployed:", await dApp.getAddress());

  // 1. Upload decentralized file on SKALE
  console.log("\n[1] Uploading on-chain file to SKALE FileStorage...");
  const rawFile = ethers.toUtf8Bytes("Demo file payload for ETHBerlin Zwei Bounty #4");
  const tx = await fileStorage.connect(creator).uploadFileSingle(
    "demo_payload.txt",
    rawFile,
    "text/plain",
    false
  );
  await tx.wait();
  const files = await fileStorage.getUserFiles(creator.address);
  const fileId = files[0];
  console.log("  File uploaded on-chain! File ID:", fileId);

  // 2. Authorize DApp as File Manager & Publish media on SKALE
  console.log("\n[2] Authorizing DApp manager and publishing media item on SKALE...");
  const authTx = await fileStorage.connect(creator).setFileManager(fileId, await dApp.getAddress(), true);
  await authTx.wait();

  const price = ethers.parseEther("0.1");
  const pubTx = await dApp.connect(creator).publishMedia(
    "Decentralized Asset 1",
    fileId,
    price,
    ethers.ZeroAddress
  );
  await pubTx.wait();
  console.log("  Publication registered on-chain!");

  // 3. Purchase access on SKALE
  console.log("\n[3] Buyer purchasing access to asset...");
  const buyTx = await dApp.connect(buyer).purchaseAccess(1, { value: price });
  await buyTx.wait();
  console.log("  Purchase confirmed! Buyer granted access to decentralized file.");

  // 4. Verify access & download file
  console.log("\n[4] Downloading full file from on-chain storage...");
  const [data, meta] = await fileStorage.connect(buyer).getFile(fileId);
  console.log("  Downloaded content:", ethers.toUtf8String(data));
  console.log("  File Size:", meta.fileSize.toString(), "bytes");

  console.log("\n=== Demo completed successfully! ===");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
