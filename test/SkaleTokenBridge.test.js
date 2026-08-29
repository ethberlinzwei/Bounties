const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("SkaleTokenBridge", function () {
  let l1MessageBridge, skaleMessageBridge;
  let l1TokenBridge, skaleTokenBridge;
  let l1Token, skaleToken;
  let owner, user1, user2, val1, val2;

  const L1_CHAIN_ID = 1;
  const SKALE_CHAIN_ID = 1337;

  beforeEach(async function () {
    [owner, user1, user2, val1, val2] = await ethers.getSigners();

    const sortedVals = [val1, val2].sort((a, b) =>
      a.address.toLowerCase().localeCompare(b.address.toLowerCase())
    );

    // Deploy L1 Message Bridge
    const SkaleMessageBridge = await ethers.getContractFactory("SkaleMessageBridge");
    l1MessageBridge = await SkaleMessageBridge.deploy(
      L1_CHAIN_ID,
      [sortedVals[0].address, sortedVals[1].address],
      2
    );
    await l1MessageBridge.waitForDeployment();

    // Deploy SKALE Message Bridge
    skaleMessageBridge = await SkaleMessageBridge.deploy(
      SKALE_CHAIN_ID,
      [sortedVals[0].address, sortedVals[1].address],
      2
    );
    await skaleMessageBridge.waitForDeployment();

    // Deploy L1 Token Bridge
    const SkaleTokenBridge = await ethers.getContractFactory("SkaleTokenBridge");
    l1TokenBridge = await SkaleTokenBridge.deploy(
      await l1MessageBridge.getAddress(),
      L1_CHAIN_ID
    );
    await l1TokenBridge.waitForDeployment();

    // Deploy SKALE Token Bridge
    skaleTokenBridge = await SkaleTokenBridge.deploy(
      await skaleMessageBridge.getAddress(),
      SKALE_CHAIN_ID
    );
    await skaleTokenBridge.waitForDeployment();

    // Configure cross-chain bridge references
    await l1TokenBridge.setRemoteBridge(SKALE_CHAIN_ID, await skaleTokenBridge.getAddress());
    await skaleTokenBridge.setRemoteBridge(L1_CHAIN_ID, await l1TokenBridge.getAddress());

    // Deploy Underlying ERC20 on L1
    const MockERC20 = await ethers.getContractFactory("MockERC20");
    l1Token = await MockERC20.deploy("Mainnet DAI", "DAI", 18);
    await l1Token.waitForDeployment();

    // Deploy Bridged ERC20 on SKALE
    const SkaleERC20 = await ethers.getContractFactory("SkaleERC20");
    skaleToken = await SkaleERC20.deploy("sDAI on SKALE", "sDAI", 18);
    await skaleToken.waitForDeployment();

    // Authorize SKALE Token Bridge to mint/burn skaleToken
    await skaleToken.setBridge(await skaleTokenBridge.getAddress(), true);

    // Register token mappings
    await l1TokenBridge.setTokenMapping(
      await l1Token.getAddress(),
      SKALE_CHAIN_ID,
      await skaleToken.getAddress()
    );
    await skaleTokenBridge.setTokenMapping(
      await skaleToken.getAddress(),
      L1_CHAIN_ID,
      await l1Token.getAddress()
    );

    // Mint initial tokens to user1 on L1
    await l1Token.mint(user1.address, ethers.parseEther("1000"));
  });

  describe("L1 -> SKALE Token Bridging (Lock and Mint)", function () {
    it("should lock tokens on L1 and mint corresponding sDAI on SKALE sidechain", async function () {
      const bridgeAmount = ethers.parseEther("250");

      // Approve L1 bridge
      await l1Token.connect(user1).approve(await l1TokenBridge.getAddress(), bridgeAmount);

      // Bridge tokens
      await expect(
        l1TokenBridge.connect(user1).bridgeTokens(
          await l1Token.getAddress(),
          bridgeAmount,
          SKALE_CHAIN_ID,
          user2.address
        )
      ).to.emit(l1TokenBridge, "TokensLocked");

      // Verify L1 balances
      expect(await l1Token.balanceOf(user1.address)).to.equal(ethers.parseEther("750"));
      expect(await l1Token.balanceOf(await l1TokenBridge.getAddress())).to.equal(bridgeAmount);

      // Simulate relaying message to SKALE
      const payload = ethers.AbiCoder.defaultAbiCoder().encode(
        ["bytes4", "address", "address", "uint256"],
        [
          ethers.keccak256(ethers.toUtf8Bytes("ACTION_MINT")).slice(0, 10),
          await skaleToken.getAddress(),
          user2.address,
          bridgeAmount,
        ]
      );

      const messageId = await skaleMessageBridge.computeMessageId(
        L1_CHAIN_ID,
        SKALE_CHAIN_ID,
        await l1TokenBridge.getAddress(),
        await skaleTokenBridge.getAddress(),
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
        sender: await l1TokenBridge.getAddress(),
        targetContract: await skaleTokenBridge.getAddress(),
        nonce: 0,
        payload: payload,
      };

      await expect(
        skaleMessageBridge.executeMessage(messageStruct, [sig1, sig2])
      )
        .to.emit(skaleTokenBridge, "TokensMinted")
        .withArgs(await skaleToken.getAddress(), user2.address, bridgeAmount, messageId);

      // Verify sDAI balance on SKALE
      expect(await skaleToken.balanceOf(user2.address)).to.equal(bridgeAmount);
    });
  });

  describe("SKALE -> L1 Token Bridging (Burn and Unlock)", function () {
    it("should burn sDAI on SKALE and unlock original DAI on L1 Mainnet", async function () {
      const bridgeAmount = ethers.parseEther("200");

      // Initial state: Lock 200 DAI in L1 bridge and mint 200 sDAI to user2
      await l1Token.mint(await l1TokenBridge.getAddress(), bridgeAmount);
      await skaleToken.mint(user2.address, bridgeAmount);

      expect(await skaleToken.balanceOf(user2.address)).to.equal(bridgeAmount);

      // User2 burns sDAI on SKALE to bridge back to L1
      await expect(
        skaleTokenBridge.connect(user2).burnAndBridge(
          await skaleToken.getAddress(),
          bridgeAmount,
          L1_CHAIN_ID,
          user1.address
        )
      ).to.emit(skaleTokenBridge, "TokensBurned");

      expect(await skaleToken.balanceOf(user2.address)).to.equal(0);

      // Simulate relaying message to L1
      const payload = ethers.AbiCoder.defaultAbiCoder().encode(
        ["bytes4", "address", "address", "uint256"],
        [
          ethers.keccak256(ethers.toUtf8Bytes("ACTION_UNLOCK")).slice(0, 10),
          await l1Token.getAddress(),
          user1.address,
          bridgeAmount,
        ]
      );

      const messageId = await l1MessageBridge.computeMessageId(
        SKALE_CHAIN_ID,
        L1_CHAIN_ID,
        await skaleTokenBridge.getAddress(),
        await l1TokenBridge.getAddress(),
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
        sender: await skaleTokenBridge.getAddress(),
        targetContract: await l1TokenBridge.getAddress(),
        nonce: 0,
        payload: payload,
      };

      const user1BalanceBefore = await l1Token.balanceOf(user1.address);

      await expect(
        l1MessageBridge.executeMessage(messageStruct, [sig1, sig2])
      )
        .to.emit(l1TokenBridge, "TokensUnlocked")
        .withArgs(await l1Token.getAddress(), user1.address, bridgeAmount, messageId);

      const user1BalanceAfter = await l1Token.balanceOf(user1.address);
      expect(user1BalanceAfter - user1BalanceBefore).to.equal(bridgeAmount);
      expect(await l1Token.balanceOf(await l1TokenBridge.getAddress())).to.equal(0);
    });
  });

  describe("Security & Validation", function () {
    it("should revert if bridging zero amount", async function () {
      await expect(
        l1TokenBridge.connect(user1).bridgeTokens(
          await l1Token.getAddress(),
          0,
          SKALE_CHAIN_ID,
          user2.address
        )
      ).to.be.revertedWithCustomError(l1TokenBridge, "InvalidAmount");
    });

    it("should revert if token has no mapping", async function () {
      const MockERC20 = await ethers.getContractFactory("MockERC20");
      const unmapped = await MockERC20.deploy("Unmapped", "UNM", 18);
      await unmapped.waitForDeployment();
      await unmapped.mint(user1.address, 100);
      await unmapped.connect(user1).approve(await l1TokenBridge.getAddress(), 100);

      await expect(
        l1TokenBridge.connect(user1).bridgeTokens(
          await unmapped.getAddress(),
          100,
          SKALE_CHAIN_ID,
          user2.address
        )
      ).to.be.revertedWithCustomError(l1TokenBridge, "InvalidTokenMapping");
    });
  });
});
