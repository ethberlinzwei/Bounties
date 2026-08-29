// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title ISkaleFileStorage
 * @dev Interface for SKALE on-chain decentralized file storage.
 */
interface ISkaleFileStorage {
    struct FileMetadata {
        bytes32 fileId;
        string filename;
        uint256 fileSize;
        uint256 chunkCount;
        uint256 uploadedChunks;
        string mimeType;
        bytes32 contentHash;
        address uploader;
        uint256 createdAt;
        bool isFinalized;
        bool isPublic;
    }

    event ChunkUploaded(bytes32 indexed fileId, uint256 indexed chunkIndex, uint256 chunkSize, address indexed uploader);
    event FileFinalized(bytes32 indexed fileId, string filename, uint256 totalSize, uint256 chunkCount, bytes32 contentHash, address indexed uploader);
    event FileDeleted(bytes32 indexed fileId, address indexed uploader);
    event AccessGranted(bytes32 indexed fileId, address indexed user);
    event AccessRevoked(bytes32 indexed fileId, address indexed user);

    function uploadChunk(bytes32 fileId, uint256 chunkIndex, bytes calldata chunkData) external;
    function finalizeFile(
        bytes32 fileId,
        string calldata filename,
        uint256 totalSize,
        uint256 chunkCount,
        string calldata mimeType,
        bytes32 contentHash,
        bool isPublic,
        address[] calldata initialShare
    ) external;
    function uploadFileSingle(
        string calldata filename,
        bytes calldata data,
        string calldata mimeType,
        bool isPublic
    ) external returns (bytes32 fileId);

    function getFileMetadata(bytes32 fileId) external view returns (FileMetadata memory);
    function getChunk(bytes32 fileId, uint256 chunkIndex) external view returns (bytes memory);
    function getFile(bytes32 fileId) external view returns (bytes memory fullData, FileMetadata memory metadata);
    function grantAccess(bytes32 fileId, address user) external;
    function revokeAccess(bytes32 fileId, address user) external;
    function setFileManager(bytes32 fileId, address manager, bool authorized) external;
    function hasAccess(bytes32 fileId, address user) external view returns (bool);
    function deleteFile(bytes32 fileId) external;
    function getUserFiles(address user) external view returns (bytes32[] memory);
}
