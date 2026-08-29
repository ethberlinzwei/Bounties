const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("SkaleScalableDApp (OmniMedia Hub)", function () {
  let fileStorage, messageBridge, scalableDApp, l1Receiver;
  let erc20Token;
  let owner, creator, buyer1, buyer2, val1, val2;

  const L1_CHAIN_ID = 1;
  const SKALE_CHAIN_ID = 1337;

  beforeEach(async function () {
    [owner, creator, buyer1, buyer2, val1, val2] = await ethers.getSigners();

    const sortedVals = [val1, val2].sort((a, b) =>
      a.address.toLowerCase().localeCompare(b.address.toLowerCase())
    );

    // Deploy File Storage
    const SkaleFileStorage = await ethers.getContractFactory("SkaleFileStorage");
    fileStorage = await SkaleFileStorage.deploy();
    await fileStorage.waitForDeployment();

    // Deploy SKALE Message Bridge
    const SkaleMessageBridge = await ethers.getContractFactory("SkaleMessageBridge");
    skaleMessageBridge = await SkaleMessageBridge.deploy(
      SKALE_CHAIN_ID,
      [sortedVals[0].address, sortedVals[1].address],
      2
    );
    await skaleMessageBridge.waitForDeployment();

    // Deploy L1 Message Bridge
    l1MessageBridge = await SkaleMessageBridge.deploy(
      L1_CHAIN_ID,
      [sortedVals[0].address, sortedVals[1].address],
      2
    );
    await l1MessageBridge.waitForDeployment();

    // Deploy Scalable DApp on SKALE
    const SkaleScalableDApp = await ethers.getContractFactory("SkaleScalableDApp");
    scalableDApp = await SkaleScalableDApp.deploy(
      await fileStorage.getAddress(),
      await skaleMessageBridge.getAddress(),
      L1_CHAIN_ID
    );
    await scalableDApp.waitForDeployment();

    // Deploy L1 Settlement Receiver on L1
    const L1SettlementReceiver = await ethers.getContractFactory("L1SettlementReceiver");
    l1Receiver = await L1SettlementReceiver.deploy(
      await l1MessageBridge.getAddress(),
      SKALE_CHAIN_ID
    );
    await l1Receiver.waitForDeployment();

    // Wire up L1 settlement contract
    await scalableDApp.setL1SettlementContract(await l1Receiver.getAddress());
    await l1Receiver.setSkaleDAppContract(await scalableDApp.getAddress());

    // Deploy ERC20 payment token
    const MockERC20 = await ethers.getContractFactory("MockERC20");
    erc20Token = await MockERC20.deploy("Payment USD", "pUSD", 18);
    await erc20Token.waitForDeployment();

    // Fund buyers with tokens
    await erc20Token.mint(buyer1.address, ethers.parseEther("500"));
    await erc20Token.mint(buyer2.address, ethers.parseEther("500"));
  });

  describe("Publishing & File Storage Integration", function () {
    it("should allow creator to upload file to FileStorage and publish media on DApp", async function () {
      const fileData = ethers.toUtf8Bytes("Exclusive Decentralized Research Paper on SKALE");
      await fileStorage.connect(creator).uploadFileSingle(
        "skale_research.pdf",
        fileData,
        "application/pdf",
        false // private
      );

      const creatorFiles = await fileStorage.getUserFiles(creator.address);
      const fileId = creatorFiles[0];

      // Publish media
      const accessPrice = ethers.parseEther("1.5");
      await expect(
        scalableDApp.connect(creator).publishMedia(
          "Decentralized Scaling Paper",
          fileId,
          accessPrice,
          ethers.ZeroAddress // ETH payment
        )
      )
        .to.emit(scalableDApp, "PublicationCreated")
        .withArgs(
          1,
          "Decentralized Scaling Paper",
          fileId,
          creator.address,
          accessPrice,
          ethers.ZeroAddress
        );

      const pub = await scalableDApp.publications(1);
      expect(pub.title).to.equal("Decentralized Scaling Paper");
      expect(pub.creator).to.equal(creator.address);
      expect(pub.accessPrice).to.equal(accessPrice);
      expect(pub.isActive).to.be.true;
    });
  });

  describe("Access Purchase & Monetization", function () {
    let fileId, pubId;
    const accessPriceEth = ethers.parseEther("0.5");

    beforeEach(async function () {
      const fileData = ethers.toUtf8Bytes("Secret Algorithmic Codebase");
      await fileStorage.connect(creator).uploadFileSingle(
        "codebase.tar.gz",
        fileData,
        "application/gzip",
        false
      );
      const creatorFiles = await fileStorage.getUserFiles(creator.address);
      fileId = creatorFiles[0];

      await scalableDApp.connect(creator).publishMedia(
        "Secret Codebase",
        fileId,
        accessPriceEth,
        ethers.ZeroAddress
      );
      pubId = 1;
    });

    it("should allow buyer to purchase access with ETH and gain file access permissions", async function () {
      // Prior to purchase, buyer1 cannot read private file
      expect(await fileStorage.hasAccess(fileId, buyer1.address)).to.be.false;

      // Buyer1 purchases access
      await expect(
        scalableDApp.connect(buyer1).purchaseAccess(pubId, { value: accessPriceEth })
      )
        .to.emit(scalableDApp, "PublicationPurchased")
        .withArgs(pubId, buyer1.address, accessPriceEth);

      expect(await scalableDApp.hasPurchased(pubId, buyer1.address)).to.be.true;
      expect(
        await scalableDApp.pendingCreatorSettlement(creator.address, ethers.ZeroAddress)
      ).to.equal(accessPriceEth);

      const pub = await scalableDApp.publications(pubId);
      expect(pub.totalPurchases).to.equal(1);
      expect(pub.totalRevenue).to.equal(accessPriceEth);
    });

    it("should allow purchase with ERC20 tokens", async function () {
      const tokenPrice = ethers.parseEther("25");
      await scalableDApp.connect(creator).publishMedia(
        "Tokenized Report",
        fileId,
        tokenPrice,
        await erc20Token.getAddress()
      );
      const erc20PubId = 2;

      await erc20Token.connect(buyer1).approve(await scalableDApp.getAddress(), tokenPrice);

      await expect(
        scalableDApp.connect(buyer1).purchaseAccess(erc20PubId)
      )
        .to.emit(scalableDApp, "PublicationPurchased")
        .withArgs(erc20PubId, buyer1.address, tokenPrice);

      expect(
        await scalableDApp.pendingCreatorSettlement(creator.address, await erc20Token.getAddress())
      ).to.equal(tokenPrice);
    });
  });

  describe("Cross-Chain Revenue Settlement to Ethereum L1", function () {
    it("should dispatch settlement message via Bridge and record settlement on L1", async function () {
      // Setup revenue
      const fileData = ethers.toUtf8Bytes("Audio track on SKALE");
      await fileStorage.connect(creator).uploadFileSingle("track.mp3", fileData, "audio/mp3", true);
      const fileId = (await fileStorage.getUserFiles(creator.address))[0];
      const price = ethers.parseEther("2.0");

      await scalableDApp.connect(creator).publishMedia("Track", fileId, price, ethers.ZeroAddress);
      await scalableDApp.connect(buyer1).purchaseAccess(1, { value: price });

      // Creator triggers cross-chain settlement to L1
      await expect(
        scalableDApp.connect(creator).settleRevenueToL1(ethers.ZeroAddress)
      ).to.emit(scalableDApp, "SettlementDispatched");

      expect(
        await scalableDApp.pendingCreatorSettlement(creator.address, ethers.ZeroAddress)
      ).to.equal(0);

      // Verify that L1 Receiver gets attested message
      const latestBlock = await ethers.provider.getBlock("latest");
      const payload = ethers.AbiCoder.defaultAbiCoder().encode(
        ["address", "address", "uint256", "uint256"],
        [creator.address, ethers.ZeroAddress, price, latestBlock.timestamp]
      );

      const messageId = await l1MessageBridge.computeMessageId(
        SKALE_CHAIN_ID,
        L1_CHAIN_ID,
        await scalableDApp.getAddress(),
        await l1Receiver.getAddress(),
        0,
        payload
      );

      const sortedVals = [val1, val2].sort((a, b) =>
        a.address.toLowerCase().localeCompare(b.address.toLowerCase())
      );
      const sig1 = await sortedVals[0].signMessage(ethers.getBytes(messageId));
      const sig2 = await sortedVals[1].signMessage(ethers.getBytes(messageId));

      const messageStruct = {
        messageId: messageId,
        sourceChainId: SKALE_CHAIN_ID,
        targetChainId: L1_CHAIN_ID,
        sender: await scalableDApp.getAddress(),
        targetContract: await l1Receiver.getAddress(),
        nonce: 0,
        payload: payload,
      };

      // Execute on L1 receiver via bridge
      await expect(
        l1MessageBridge.executeMessage(messageStruct, [sig1, sig2])
      )
        .to.emit(l1Receiver, "SettlementReceived")
        .withArgs(messageId, creator.address, ethers.ZeroAddress, price, latestBlock.timestamp);

      expect(await l1Receiver.totalSettledForCreator(creator.address)).to.equal(price);
    });
  });

  describe("High-Throughput Batch Processing", function () {
    it("should execute multiple operations in a single atomic transaction", async function () {
      // Prepare 3 file uploads
      const fileData1 = ethers.toUtf8Bytes("Batch Item 1");
      const fileData2 = ethers.toUtf8Bytes("Batch Item 2");
      const fileData3 = ethers.toUtf8Bytes("Batch Item 3");

      await fileStorage.connect(creator).uploadFileSingle("batch1.txt", fileData1, "text/plain", true);
      await fileStorage.connect(creator).uploadFileSingle("batch2.txt", fileData2, "text/plain", true);
      await fileStorage.connect(creator).uploadFileSingle("batch3.txt", fileData3, "text/plain", true);

      const files = await fileStorage.getUserFiles(creator.address);

      // Encode batch publishing calls
      const call1 = scalableDApp.interface.encodeFunctionData("publishMedia", [
        "Batch Publication 1",
        files[0],
        ethers.parseEther("0.1"),
        ethers.ZeroAddress,
      ]);
      const call2 = scalableDApp.interface.encodeFunctionData("publishMedia", [
        "Batch Publication 2",
        files[1],
        ethers.parseEther("0.2"),
        ethers.ZeroAddress,
      ]);
      const call3 = scalableDApp.interface.encodeFunctionData("publishMedia", [
        "Batch Publication 3",
        files[2],
        ethers.parseEther("0.3"),
        ethers.ZeroAddress,
      ]);

      await expect(scalableDApp.connect(creator).batchExecute([call1, call2, call3]))
        .to.emit(scalableDApp, "BatchExecuted")
        .withArgs(creator.address, 3);

      expect(await scalableDApp.nextPublicationId()).to.equal(4);
      const pub3 = await scalableDApp.publications(3);
      expect(pub3.title).to.equal("Batch Publication 3");
      expect(pub3.accessPrice).to.equal(ethers.parseEther("0.3"));
    });
  });

  describe("Edge Cases & Invariants", function () {
    it("should refund excess ETH sent during access purchase", async function () {
      const fileData = ethers.toUtf8Bytes("Audio track to buy");
      await fileStorage.connect(creator).uploadFileSingle("track.mp3", fileData, "audio/mp3", true);
      const fileId = (await fileStorage.getUserFiles(creator.address))[0];
      const price = ethers.parseEther("1.0");

      await scalableDApp.connect(creator).publishMedia("Track", fileId, price, ethers.ZeroAddress);

      const balanceBefore = await ethers.provider.getBalance(buyer1.address);
      const tx = await scalableDApp.connect(buyer1).purchaseAccess(1, {
        value: ethers.parseEther("2.5"), // overpay by 1.5 ETH
      });
      const receipt = await tx.wait();
      const gasSpent = receipt.gasUsed * receipt.gasPrice;
      const balanceAfter = await ethers.provider.getBalance(buyer1.address);

      // Exactly 1.0 ETH spent + gas
      expect(balanceBefore - balanceAfter - gasSpent).to.equal(price);
    });

    it("should revert if creator attempts to settle zero pending revenue to L1", async function () {
      await expect(
        scalableDApp.connect(creator).settleRevenueToL1(ethers.ZeroAddress)
      ).to.be.revertedWithCustomError(scalableDApp, "NoPendingBalance");
    });

    it("should handle incoming cross-chain governance messages to deactivate/activate publication", async function () {
      const fileData = ethers.toUtf8Bytes("Track to moderate");
      await fileStorage.connect(creator).uploadFileSingle("track.mp3", fileData, "audio/mp3", true);
      const fileId = (await fileStorage.getUserFiles(creator.address))[0];
      await scalableDApp.connect(creator).publishMedia("Moderated Track", fileId, 100, ethers.ZeroAddress);

      expect((await scalableDApp.publications(1)).isActive).to.be.true;

      // Simulate L1 Governance deactivating publication 1
      const payload = ethers.AbiCoder.defaultAbiCoder().encode(["uint256", "bool"], [1, false]);
      const messageId = await skaleMessageBridge.computeMessageId(
        L1_CHAIN_ID,
        SKALE_CHAIN_ID,
        await l1Receiver.getAddress(),
        await scalableDApp.getAddress(),
        0,
        payload
      );

      const sortedVals = [val1, val2].sort((a, b) =>
        a.address.toLowerCase().localeCompare(b.address.toLowerCase())
      );
      const sig1 = await sortedVals[0].signMessage(ethers.getBytes(messageId));
      const sig2 = await sortedVals[1].signMessage(ethers.getBytes(messageId));

      const messageStruct = {
        messageId: messageId,
        sourceChainId: L1_CHAIN_ID,
        targetChainId: SKALE_CHAIN_ID,
        sender: await l1Receiver.getAddress(),
        targetContract: await scalableDApp.getAddress(),
        nonce: 0,
        payload: payload,
      };

      await expect(skaleMessageBridge.executeMessage(messageStruct, [sig1, sig2]))
        .to.emit(scalableDApp, "PublicationStatusUpdated")
        .withArgs(1, false);

      expect((await scalableDApp.publications(1)).isActive).to.be.false;

      // Attempting to purchase deactivated publication reverts
      await expect(
        scalableDApp.connect(buyer1).purchaseAccess(1, { value: 100 })
      ).to.be.revertedWithCustomError(scalableDApp, "PublicationInactive");
    });
  });
});
