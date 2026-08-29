/**
 * @title SkaleClientSDK
 * @notice Client SDK for interacting with SKALE Decentralized Stack:
 *         - On-chain chunked FileStorage
 *         - Interchain Message Bridge
 *         - Scalable DApp operations
 */

class SkaleClientSDK {
  constructor(ethersProviderOrSigner, contracts = {}) {
    this.signer = ethersProviderOrSigner;
    this.fileStorage = contracts.fileStorage;
    this.messageBridge = contracts.messageBridge;
    this.tokenBridge = contracts.tokenBridge;
    this.dApp = contracts.dApp;
    this.maxChunkSize = 100 * 1024; // 100 KB
  }

  /**
   * Uploads a file (single or multi-chunk) to SKALE on-chain FileStorage.
   */
  async uploadFile({ filename, dataBuffer, mimeType, isPublic = true }) {
    if (!this.fileStorage) throw new Error("FileStorage contract not initialized");

    const totalSize = dataBuffer.length;

    if (totalSize <= this.maxChunkSize) {
      // Single chunk fast path
      const tx = await this.fileStorage.uploadFileSingle(filename, dataBuffer, mimeType, isPublic);
      const receipt = await tx.wait();
      const userAddress = await this.signer.getAddress();
      const files = await this.fileStorage.getUserFiles(userAddress);
      const fileId = files[files.length - 1];
      return { fileId, receipt };
    } else {
      // Multi-chunk upload
      const userAddress = await this.signer.getAddress();
      const timestamp = Math.floor(Date.now() / 1000);
      const chunkCount = Math.ceil(totalSize / this.maxChunkSize);
      
      const { ethers } = require("ethers");
      const fileId = ethers.keccak256(
        ethers.AbiCoder.defaultAbiCoder().encode(
          ["address", "string", "uint256"],
          [userAddress, filename, timestamp]
        )
      );

      for (let i = 0; i < chunkCount; i++) {
        const start = i * this.maxChunkSize;
        const end = Math.min(start + this.maxChunkSize, totalSize);
        const chunk = dataBuffer.slice(start, end);
        const tx = await this.fileStorage.uploadChunk(fileId, i, chunk);
        await tx.wait();
      }

      const contentHash = ethers.keccak256(dataBuffer);
      const finalizeTx = await this.fileStorage.finalizeFile(
        fileId,
        filename,
        totalSize,
        chunkCount,
        mimeType,
        contentHash,
        isPublic,
        []
      );
      const receipt = await finalizeTx.wait();
      return { fileId, receipt };
    }
  }

  /**
   * Downloads and reconstructs a file from SKALE on-chain FileStorage.
   */
  async downloadFile(fileId) {
    if (!this.fileStorage) throw new Error("FileStorage contract not initialized");
    const [fullData, metadata] = await this.fileStorage.getFile(fileId);
    return { data: fullData, metadata };
  }

  /**
   * Dispatches an interchain message to another EVM chain (e.g. Ethereum L1).
   */
  async dispatchCrossChainMessage(targetChainId, targetContract, payload) {
    if (!this.messageBridge) throw new Error("MessageBridge contract not initialized");
    const tx = await this.messageBridge.dispatchMessage(targetChainId, targetContract, payload);
    const receipt = await tx.wait();
    return { receipt };
  }
}

module.exports = { SkaleClientSDK };
