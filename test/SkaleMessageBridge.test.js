const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("SkaleMessageBridge", function () {
  let bridge;
  let owner, user1, user2, val1, val2, val3, nonValidator;
  let receiverContract;

  const L1_CHAIN_ID = 1;
  const SKALE_CHAIN_ID = 1337;

  beforeEach(async function () {
    [owner, user1, user2, val1, val2, val3, nonValidator] = await ethers.getSigners();

    // Sort validators by address ascending to satisfy verifySignatures order check
    const sortedValidators = [val1, val2, val3].sort((a, b) =>
      a.address.toLowerCase().localeCompare(b.address.toLowerCase())
    );

    const SkaleMessageBridge = await ethers.getContractFactory("SkaleMessageBridge");
    bridge = await SkaleMessageBridge.deploy(
      SKALE_CHAIN_ID,
      [sortedValidators[0].address, sortedValidators[1].address, sortedValidators[2].address],
      2 // threshold of 2 out of 3
    );
    await bridge.waitForDeployment();

    // Deploy L1SettlementReceiver as a test receiver
    const L1SettlementReceiver = await ethers.getContractFactory("L1SettlementReceiver");
    receiverContract = await L1SettlementReceiver.deploy(await bridge.getAddress(), L1_CHAIN_ID);
    await receiverContract.waitForDeployment();
  });

  describe("Message Dispatching", function () {
    it("should successfully dispatch an interchain message and increment nonce", async function () {
      const payload = ethers.toUtf8Bytes("Sample interchain payload");
      const targetChainId = L1_CHAIN_ID;
      const targetContract = await receiverContract.getAddress();

      const nextNonceBefore = await bridge.getNextNonce(user1.address, targetChainId);
      expect(nextNonceBefore).to.equal(0);

      const computedId = await bridge.computeMessageId(
        SKALE_CHAIN_ID,
        targetChainId,
        user1.address,
        targetContract,
        0,
        payload
      );

      await expect(
        bridge.connect(user1).dispatchMessage(targetChainId, targetContract, payload)
      )
        .to.emit(bridge, "MessageDispatched")
        .withArgs(
          computedId,
          SKALE_CHAIN_ID,
          targetChainId,
          user1.address,
          targetContract,
          0,
          payload
        );

      const nextNonceAfter = await bridge.getNextNonce(user1.address, targetChainId);
      expect(nextNonceAfter).to.equal(1);
    });

    it("should revert if targetChainId is currentChainId or 0", async function () {
      await expect(
        bridge.connect(user1).dispatchMessage(SKALE_CHAIN_ID, user2.address, "0x1234")
      ).to.be.revertedWithCustomError(bridge, "InvalidChainId");

      await expect(
        bridge.connect(user1).dispatchMessage(0, user2.address, "0x1234")
      ).to.be.revertedWithCustomError(bridge, "InvalidChainId");
    });
  });

  describe("Cryptographic Threshold Verification & Execution", function () {
    it("should execute a valid message with threshold signatures from registered validators", async function () {
      const sourceChainId = L1_CHAIN_ID;
      const targetChainId = SKALE_CHAIN_ID;
      const sender = user1.address;
      const targetContract = await receiverContract.getAddress();
      const nonce = 0;
      const payload = ethers.AbiCoder.defaultAbiCoder().encode(
        ["address", "address", "uint256", "uint256"],
        [user1.address, ethers.ZeroAddress, ethers.parseEther("10"), 1700000000]
      );

      const messageId = await bridge.computeMessageId(
        sourceChainId,
        targetChainId,
        sender,
        targetContract,
        nonce,
        payload
      );

      // Configure receiver
      await receiverContract.setSkaleDAppContract(sender);

      // Sign message with validators
      const allVals = [val1, val2, val3].sort((a, b) =>
        a.address.toLowerCase().localeCompare(b.address.toLowerCase())
      );

      // Take 2 validators (meets threshold 2)
      const sig1 = await allVals[0].signMessage(ethers.getBytes(messageId));
      const sig2 = await allVals[1].signMessage(ethers.getBytes(messageId));

      const messageStruct = {
        messageId: messageId,
        sourceChainId: sourceChainId,
        targetChainId: targetChainId,
        sender: sender,
        targetContract: targetContract,
        nonce: nonce,
        payload: payload,
      };

      await expect(
        bridge.executeMessage(messageStruct, [sig1, sig2])
      )
        .to.emit(bridge, "MessageExecuted")
        .withArgs(messageId, true, "0x9b477aeb00000000000000000000000000000000000000000000000000000000"); // onMessageReceived selector

      expect(await bridge.isMessageProcessed(messageId)).to.be.true;
      expect(await receiverContract.getSettlementsCount()).to.equal(1);
      expect(await receiverContract.totalSettledForCreator(user1.address)).to.equal(
        ethers.parseEther("10")
      );
    });

    it("should prevent replay attacks when attempting to re-execute processed message", async function () {
      const sourceChainId = L1_CHAIN_ID;
      const targetChainId = SKALE_CHAIN_ID;
      const sender = user1.address;
      const targetContract = await receiverContract.getAddress();
      const nonce = 1;
      const payload = ethers.AbiCoder.defaultAbiCoder().encode(
        ["address", "address", "uint256", "uint256"],
        [user1.address, ethers.ZeroAddress, ethers.parseEther("5"), 1700000000]
      );

      const messageId = await bridge.computeMessageId(
        sourceChainId,
        targetChainId,
        sender,
        targetContract,
        nonce,
        payload
      );

      await receiverContract.setSkaleDAppContract(sender);

      const allVals = [val1, val2, val3].sort((a, b) =>
        a.address.toLowerCase().localeCompare(b.address.toLowerCase())
      );

      const sig1 = await allVals[0].signMessage(ethers.getBytes(messageId));
      const sig2 = await allVals[1].signMessage(ethers.getBytes(messageId));

      const messageStruct = {
        messageId: messageId,
        sourceChainId: sourceChainId,
        targetChainId: targetChainId,
        sender: sender,
        targetContract: targetContract,
        nonce: nonce,
        payload: payload,
      };

      await bridge.executeMessage(messageStruct, [sig1, sig2]);

      // Replay attempt
      await expect(
        bridge.executeMessage(messageStruct, [sig1, sig2])
      ).to.be.revertedWithCustomError(bridge, "MessageAlreadyProcessed");
    });

    it("should reject execution if signatures are below threshold", async function () {
      const messageId = ethers.keccak256(ethers.toUtf8Bytes("random-msg"));
      const sig1 = await val1.signMessage(ethers.getBytes(messageId));

      await expect(
        bridge.verifySignatures(messageId, [sig1])
      ).to.be.revertedWithCustomError(bridge, "ThresholdNotMet");
    });

    it("should reject signatures from unregistered non-validators", async function () {
      const allVals = [val1, nonValidator].sort((a, b) =>
        a.address.toLowerCase().localeCompare(b.address.toLowerCase())
      );
      const messageId = ethers.keccak256(ethers.toUtf8Bytes("random-msg-2"));
      const sig1 = await allVals[0].signMessage(ethers.getBytes(messageId));
      const sig2 = await allVals[1].signMessage(ethers.getBytes(messageId));

      await expect(
        bridge.verifySignatures(messageId, [sig1, sig2])
      ).to.be.revertedWithCustomError(bridge, "InvalidValidatorSignature");
    });
  });

  describe("Validator Set Governance", function () {
    it("should allow owner to add, remove validators and update threshold", async function () {
      const newValidator = nonValidator.address;

      await expect(bridge.connect(owner).addValidator(newValidator))
        .to.emit(bridge, "ValidatorAdded")
        .withArgs(newValidator);

      expect(await bridge.isValidator(newValidator)).to.be.true;

      await expect(bridge.connect(owner).setThreshold(3))
        .to.emit(bridge, "ThresholdUpdated")
        .withArgs(3);

      expect(await bridge.validatorThreshold()).to.equal(3);

      await expect(bridge.connect(owner).removeValidator(newValidator))
        .to.emit(bridge, "ValidatorRemoved")
        .withArgs(newValidator);

      expect(await bridge.isValidator(newValidator)).to.be.false;
    });

    it("should revert if adding an already existing validator or address zero", async function () {
      await expect(
        bridge.connect(owner).addValidator(val1.address)
      ).to.be.revertedWithCustomError(bridge, "ValidatorAlreadyExists");

      await expect(
        bridge.connect(owner).addValidator(ethers.ZeroAddress)
      ).to.be.revertedWithCustomError(bridge, "ValidatorAlreadyExists");
    });

    it("should revert if removing a non-existent validator", async function () {
      await expect(
        bridge.connect(owner).removeValidator(nonValidator.address)
      ).to.be.revertedWithCustomError(bridge, "ValidatorNotFound");
    });

    it("should revert if setting threshold to 0 or exceeding validator count", async function () {
      await expect(
        bridge.connect(owner).setThreshold(0)
      ).to.be.revertedWithCustomError(bridge, "InvalidThreshold");

      await expect(
        bridge.connect(owner).setThreshold(100)
      ).to.be.revertedWithCustomError(bridge, "InvalidThreshold");
    });
  });
});
