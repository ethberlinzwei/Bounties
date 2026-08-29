const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("SkaleFileStorage", function () {
  let fileStorage;
  let owner, user1, user2, user3;

  beforeEach(async function () {
    [owner, user1, user2, user3] = await ethers.getSigners();

    const SkaleFileStorage = await ethers.getContractFactory("SkaleFileStorage");
    fileStorage = await SkaleFileStorage.deploy();
    await fileStorage.waitForDeployment();
  });

  describe("Single Chunk File Upload", function () {
    it("should allow single-chunk upload and auto-finalize correctly", async function () {
      const filename = "whitepaper.pdf";
      const sampleData = ethers.toUtf8Bytes("SKALE Network: High-Throughput Elastic Sidechains");
      const mimeType = "application/pdf";
      const isPublic = true;

      const tx = await fileStorage.connect(user1).uploadFileSingle(
        filename,
        sampleData,
        mimeType,
        isPublic
      );
      const receipt = await tx.wait();

      const userFiles = await fileStorage.getUserFiles(user1.address);
      expect(userFiles.length).to.equal(1);
      const fileId = userFiles[0];

      const meta = await fileStorage.getFileMetadata(fileId);
      expect(meta.filename).to.equal(filename);
      expect(meta.fileSize).to.equal(sampleData.length);
      expect(meta.chunkCount).to.equal(1);
      expect(meta.uploadedChunks).to.equal(1);
      expect(meta.mimeType).to.equal(mimeType);
      expect(meta.contentHash).to.equal(ethers.keccak256(sampleData));
      expect(meta.uploader).to.equal(user1.address);
      expect(meta.isFinalized).to.be.true;
      expect(meta.isPublic).to.be.true;

      const [retrievedData, retrievedMeta] = await fileStorage.getFile(fileId);
      expect(ethers.toUtf8String(retrievedData)).to.equal(
        "SKALE Network: High-Throughput Elastic Sidechains"
      );
      expect(retrievedMeta.filename).to.equal(filename);
    });

    it("should revert single-chunk upload if data is empty", async function () {
      await expect(
        fileStorage.connect(user1).uploadFileSingle("empty.txt", "0x", "text/plain", true)
      ).to.be.revertedWithCustomError(fileStorage, "ChunkTooLarge");
    });
  });

  describe("Multi-Chunk File Upload & Finalization", function () {
    it("should upload multiple chunks, verify integrity, and assemble full file", async function () {
      const fileId = ethers.keccak256(ethers.toUtf8Bytes("file-multi-chunk-001"));
      const chunk1 = ethers.toUtf8Bytes("Chunk 1: Elastic Architecture; ");
      const chunk2 = ethers.toUtf8Bytes("Chunk 2: Zero Gas Transactions; ");
      const chunk3 = ethers.toUtf8Bytes("Chunk 3: Interchain Messaging Agent.");

      const fullData = ethers.concat([chunk1, chunk2, chunk3]);
      const contentHash = ethers.keccak256(fullData);

      // Upload Chunk 0
      await expect(fileStorage.connect(user1).uploadChunk(fileId, 0, chunk1))
        .to.emit(fileStorage, "ChunkUploaded")
        .withArgs(fileId, 0, chunk1.length, user1.address);

      // Upload Chunk 1
      await expect(fileStorage.connect(user1).uploadChunk(fileId, 1, chunk2))
        .to.emit(fileStorage, "ChunkUploaded")
        .withArgs(fileId, 1, chunk2.length, user1.address);

      // Upload Chunk 2
      await expect(fileStorage.connect(user1).uploadChunk(fileId, 2, chunk3))
        .to.emit(fileStorage, "ChunkUploaded")
        .withArgs(fileId, 2, chunk3.length, user1.address);

      // Finalize File
      await expect(
        fileStorage.connect(user1).finalizeFile(
          fileId,
          "skale_stack_overview.txt",
          fullData.length,
          3,
          "text/plain",
          contentHash,
          false, // private file
          [user2.address] // share with user2
        )
      )
        .to.emit(fileStorage, "FileFinalized")
        .withArgs(fileId, "skale_stack_overview.txt", fullData.length, 3, contentHash, user1.address)
        .and.to.emit(fileStorage, "AccessGranted")
        .withArgs(fileId, user2.address);

      // Reconstruct file
      const [reconstructed, meta] = await fileStorage.connect(user1).getFile(fileId);
      expect(ethers.toUtf8String(reconstructed)).to.equal(ethers.toUtf8String(fullData));
      expect(meta.isFinalized).to.be.true;
      expect(meta.uploadedChunks).to.equal(3);
    });

    it("should revert chunk upload from non-uploader", async function () {
      const fileId = ethers.keccak256(ethers.toUtf8Bytes("unauth-file"));
      const chunk1 = ethers.toUtf8Bytes("Data chunk");

      await fileStorage.connect(user1).uploadChunk(fileId, 0, chunk1);

      await expect(
        fileStorage.connect(user2).uploadChunk(fileId, 1, chunk1)
      ).to.be.revertedWithCustomError(fileStorage, "UnauthorizedAccess");
    });

    it("should revert finalize if chunk count does not match uploaded chunks", async function () {
      const fileId = ethers.keccak256(ethers.toUtf8Bytes("incomplete-file"));
      const chunk = ethers.toUtf8Bytes("Only one chunk");

      await fileStorage.connect(user1).uploadChunk(fileId, 0, chunk);

      await expect(
        fileStorage.connect(user1).finalizeFile(
          fileId,
          "incomplete.txt",
          chunk.length,
          3, // expects 3 chunks
          "text/plain",
          ethers.keccak256(chunk),
          true,
          []
        )
      ).to.be.revertedWithCustomError(fileStorage, "IncompleteUpload");
    });
  });

  describe("Access Control & Permissions", function () {
    it("should enforce private file access restrictions and allow granting/revoking", async function () {
      const fileId = ethers.keccak256(ethers.toUtf8Bytes("confidential-report"));
      const chunk = ethers.toUtf8Bytes("Highly confidential payload");

      await fileStorage.connect(user1).uploadChunk(fileId, 0, chunk);
      await fileStorage.connect(user1).finalizeFile(
        fileId,
        "confidential.txt",
        chunk.length,
        1,
        "text/plain",
        ethers.keccak256(chunk),
        false, // private
        []
      );

      // user1 (uploader) has access
      expect(await fileStorage.hasAccess(fileId, user1.address)).to.be.true;
      // user2 does not have access
      expect(await fileStorage.hasAccess(fileId, user2.address)).to.be.false;

      // user2 attempting to get chunk or file reverts
      await expect(
        fileStorage.connect(user2).getChunk(fileId, 0)
      ).to.be.revertedWithCustomError(fileStorage, "UnauthorizedAccess");

      await expect(
        fileStorage.connect(user2).getFile(fileId)
      ).to.be.revertedWithCustomError(fileStorage, "UnauthorizedAccess");

      // Grant access to user2
      await expect(fileStorage.connect(user1).grantAccess(fileId, user2.address))
        .to.emit(fileStorage, "AccessGranted")
        .withArgs(fileId, user2.address);

      expect(await fileStorage.hasAccess(fileId, user2.address)).to.be.true;

      const [data] = await fileStorage.connect(user2).getFile(fileId);
      expect(ethers.toUtf8String(data)).to.equal("Highly confidential payload");

      // Revoke access from user2
      await expect(fileStorage.connect(user1).revokeAccess(fileId, user2.address))
        .to.emit(fileStorage, "AccessRevoked")
        .withArgs(fileId, user2.address);

      expect(await fileStorage.hasAccess(fileId, user2.address)).to.be.false;
      await expect(
        fileStorage.connect(user2).getFile(fileId)
      ).to.be.revertedWithCustomError(fileStorage, "UnauthorizedAccess");
    });
  });

  describe("File Deletion & Storage Accounting", function () {
    it("should allow uploader to delete file and correctly decrement accounting totals", async function () {
      const data = ethers.toUtf8Bytes("Temporary file to delete");
      await fileStorage.connect(user1).uploadFileSingle("temp.txt", data, "text/plain", true);

      const userFiles = await fileStorage.getUserFiles(user1.address);
      const fileId = userFiles[0];

      expect(await fileStorage.totalFilesCount()).to.equal(1);
      expect(await fileStorage.totalBytesStored()).to.equal(data.length);

      await expect(fileStorage.connect(user1).deleteFile(fileId))
        .to.emit(fileStorage, "FileDeleted")
        .withArgs(fileId, user1.address);

      expect(await fileStorage.totalFilesCount()).to.equal(0);
      expect(await fileStorage.totalBytesStored()).to.equal(0);

      await expect(
        fileStorage.getFileMetadata(fileId)
      ).to.be.revertedWithCustomError(fileStorage, "FileNotFound");
    });

    it("should revert if unauthorized user tries to delete file", async function () {
      const data = ethers.toUtf8Bytes("Permanent file");
      await fileStorage.connect(user1).uploadFileSingle("perm.txt", data, "text/plain", true);

      const userFiles = await fileStorage.getUserFiles(user1.address);
      const fileId = userFiles[0];

      await expect(
        fileStorage.connect(user2).deleteFile(fileId)
      ).to.be.revertedWithCustomError(fileStorage, "UnauthorizedAccess");
    });

    it("should allow contract owner to delete file in administrative emergency", async function () {
      const data = ethers.toUtf8Bytes("Report to remove");
      await fileStorage.connect(user1).uploadFileSingle("report.txt", data, "text/plain", true);

      const userFiles = await fileStorage.getUserFiles(user1.address);
      const fileId = userFiles[0];

      await expect(fileStorage.connect(owner).deleteFile(fileId))
        .to.emit(fileStorage, "FileDeleted")
        .withArgs(fileId, owner.address);

      expect(await fileStorage.totalFilesCount()).to.equal(0);
    });

    it("should revert getFile on non-finalized file", async function () {
      const fileId = ethers.keccak256(ethers.toUtf8Bytes("unfinalized-test"));
      const chunk = ethers.toUtf8Bytes("Partial chunk");
      await fileStorage.connect(user1).uploadChunk(fileId, 0, chunk);

      await expect(
        fileStorage.connect(user1).getFile(fileId)
      ).to.be.revertedWithCustomError(fileStorage, "FileNotFinalized");
    });

    it("should revert finalizing an already finalized file", async function () {
      const data = ethers.toUtf8Bytes("Single chunk finalized");
      await fileStorage.connect(user1).uploadFileSingle("test.txt", data, "text/plain", true);
      const fileId = (await fileStorage.getUserFiles(user1.address))[0];

      await expect(
        fileStorage.connect(user1).finalizeFile(
          fileId,
          "test2.txt",
          data.length,
          1,
          "text/plain",
          ethers.keccak256(data),
          true,
          []
        )
      ).to.be.revertedWithCustomError(fileStorage, "FileAlreadyFinalized");
    });
  });
});
