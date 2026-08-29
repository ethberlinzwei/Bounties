// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "../interfaces/ISkaleFileStorage.sol";

/**
 * @title SkaleFileStorage
 * @notice Native on-chain decentralized file storage implementation designed for SKALE Network.
 * @dev Enables chunked upload, assembly, content verification, and cryptographic permissioning.
 */
contract SkaleFileStorage is ISkaleFileStorage, Ownable, ReentrancyGuard {
    // Maximum chunk size to prevent transaction payload limits (default 100 KB)
    uint256 public constant MAX_CHUNK_SIZE = 100 * 1024;

    // Storage of file metadata: fileId => FileMetadata
    mapping(bytes32 => FileMetadata) private _files;

    // Storage of chunks: fileId => chunkIndex => chunk bytes
    mapping(bytes32 => mapping(uint256 => bytes)) private _fileChunks;

    // Storage of access permissions: fileId => user => bool
    mapping(bytes32 => mapping(address => bool)) private _accessPermissions;

    // Storage of authorized managers: fileId => manager => bool
    mapping(bytes32 => mapping(address => bool)) private _fileManagers;

    // User uploaded file registry: user => list of fileIds
    mapping(address => bytes32[]) private _userFiles;

    // Total files stored count
    uint256 public totalFilesCount;
    // Total bytes stored
    uint256 public totalBytesStored;

    event FileManagerUpdated(bytes32 indexed fileId, address indexed manager, bool authorized);

    // Custom Errors
    error FileAlreadyExists();
    error FileNotFound();
    error FileAlreadyFinalized();
    error FileNotFinalized();
    error InvalidChunkIndex();
    error ChunkTooLarge();
    error UnauthorizedAccess();
    error IncompleteUpload();
    error InvalidParameters();

    constructor() Ownable(msg.sender) {}

    /**
     * @notice Uploads a single chunk for a file.
     * @param fileId Unique identifier for the file (e.g. keccak256 hash of name + uploader + timestamp).
     * @param chunkIndex 0-indexed position of this chunk in the file.
     * @param chunkData The raw byte content of this chunk.
     */
    function uploadChunk(
        bytes32 fileId,
        uint256 chunkIndex,
        bytes calldata chunkData
    ) external override nonReentrant {
        if (chunkData.length == 0 || chunkData.length > MAX_CHUNK_SIZE) {
            revert ChunkTooLarge();
        }

        FileMetadata storage file = _files[fileId];

        if (file.isFinalized) {
            revert FileAlreadyFinalized();
        }

        // If file record does not exist yet, initialize it
        if (file.uploader == address(0)) {
            file.fileId = fileId;
            file.uploader = msg.sender;
            file.createdAt = block.timestamp;
            _userFiles[msg.sender].push(fileId);
            totalFilesCount++;
        } else if (file.uploader != msg.sender) {
            revert UnauthorizedAccess();
        }

        // Check if this chunk is already uploaded
        if (_fileChunks[fileId][chunkIndex].length == 0) {
            file.uploadedChunks++;
        }

        file.fileSize += chunkData.length;
        _fileChunks[fileId][chunkIndex] = chunkData;
        totalBytesStored += chunkData.length;

        emit ChunkUploaded(fileId, chunkIndex, chunkData.length, msg.sender);
    }

    /**
     * @notice Finalizes an uploaded file once all chunks are staged.
     * @param fileId Unique file identifier.
     * @param filename Human-readable name of the file.
     * @param totalSize Declared total size in bytes.
     * @param chunkCount Expected total number of chunks.
     * @param mimeType MIME type string (e.g. 'image/png', 'application/json').
     * @param contentHash Cryptographic digest (keccak256) of entire file.
     * @param isPublic Whether file can be read without specific permissions.
     * @param initialShare Initial addresses granted read access.
     */
    function finalizeFile(
        bytes32 fileId,
        string calldata filename,
        uint256 totalSize,
        uint256 chunkCount,
        string calldata mimeType,
        bytes32 contentHash,
        bool isPublic,
        address[] calldata initialShare
    ) external override nonReentrant {
        FileMetadata storage file = _files[fileId];

        if (file.uploader != msg.sender) {
            revert UnauthorizedAccess();
        }
        if (file.isFinalized) {
            revert FileAlreadyFinalized();
        }
        if (file.uploadedChunks != chunkCount || chunkCount == 0) {
            revert IncompleteUpload();
        }

        file.filename = filename;
        file.chunkCount = chunkCount;
        file.mimeType = mimeType;
        file.contentHash = contentHash;
        file.isFinalized = true;
        file.isPublic = isPublic;

        for (uint256 i = 0; i < initialShare.length; i++) {
            _accessPermissions[fileId][initialShare[i]] = true;
            emit AccessGranted(fileId, initialShare[i]);
        }

        emit FileFinalized(fileId, filename, totalSize, chunkCount, contentHash, msg.sender);
    }

    /**
     * @notice Convenience method for uploading and finalizing single-chunk files in a single call.
     * @param filename Human-readable name.
     * @param data Full raw byte content.
     * @param mimeType MIME type.
     * @param isPublic Public accessibility flag.
     * @return fileId The generated unique file identifier.
     */
    function uploadFileSingle(
        string calldata filename,
        bytes calldata data,
        string calldata mimeType,
        bool isPublic
    ) external override nonReentrant returns (bytes32 fileId) {
        if (data.length == 0 || data.length > MAX_CHUNK_SIZE) {
            revert ChunkTooLarge();
        }

        fileId = keccak256(abi.encodePacked(msg.sender, filename, block.timestamp, _userFiles[msg.sender].length));
        
        if (_files[fileId].uploader != address(0)) {
            revert FileAlreadyExists();
        }

        bytes32 hash = keccak256(data);

        FileMetadata storage file = _files[fileId];
        file.fileId = fileId;
        file.filename = filename;
        file.fileSize = data.length;
        file.chunkCount = 1;
        file.uploadedChunks = 1;
        file.mimeType = mimeType;
        file.contentHash = hash;
        file.uploader = msg.sender;
        file.createdAt = block.timestamp;
        file.isFinalized = true;
        file.isPublic = isPublic;

        _fileChunks[fileId][0] = data;
        _userFiles[msg.sender].push(fileId);

        totalFilesCount++;
        totalBytesStored += data.length;

        emit ChunkUploaded(fileId, 0, data.length, msg.sender);
        emit FileFinalized(fileId, filename, data.length, 1, hash, msg.sender);
    }

    /**
     * @notice Retrieves file metadata.
     * @param fileId Unique file identifier.
     */
    function getFileMetadata(bytes32 fileId) external view override returns (FileMetadata memory) {
        FileMetadata memory file = _files[fileId];
        if (file.uploader == address(0)) {
            revert FileNotFound();
        }
        return file;
    }

    /**
     * @notice Retrieves a specific chunk of a file.
     * @param fileId Unique file identifier.
     * @param chunkIndex Chunk index.
     */
    function getChunk(bytes32 fileId, uint256 chunkIndex) external view override returns (bytes memory) {
        FileMetadata memory file = _files[fileId];
        if (file.uploader == address(0)) {
            revert FileNotFound();
        }
        if (!file.isPublic && file.uploader != msg.sender && !_accessPermissions[fileId][msg.sender]) {
            revert UnauthorizedAccess();
        }
        if (chunkIndex >= file.chunkCount && file.isFinalized) {
            revert InvalidChunkIndex();
        }

        return _fileChunks[fileId][chunkIndex];
    }

    /**
     * @notice Assembles and returns the complete file bytes along with metadata.
     * @param fileId Unique file identifier.
     */
    function getFile(bytes32 fileId) external view override returns (bytes memory fullData, FileMetadata memory metadata) {
        metadata = _files[fileId];
        if (metadata.uploader == address(0)) {
            revert FileNotFound();
        }
        if (!metadata.isFinalized) {
            revert FileNotFinalized();
        }
        if (!metadata.isPublic && metadata.uploader != msg.sender && !_accessPermissions[fileId][msg.sender]) {
            revert UnauthorizedAccess();
        }

        fullData = new bytes(metadata.fileSize);
        uint256 offset = 0;

        for (uint256 i = 0; i < metadata.chunkCount; i++) {
            bytes storage chunk = _fileChunks[fileId][i];
            uint256 chunkLen = chunk.length;
            
            for (uint256 j = 0; j < chunkLen; j++) {
                fullData[offset + j] = chunk[j];
            }
            offset += chunkLen;
        }

        return (fullData, metadata);
    }

    /**
     * @notice Authorizes a manager (e.g. dApp contract) to grant access to buyers/recipients.
     */
    function setFileManager(bytes32 fileId, address manager, bool authorized) external override {
        FileMetadata storage file = _files[fileId];
        if (file.uploader != msg.sender && owner() != msg.sender) {
            revert UnauthorizedAccess();
        }
        _fileManagers[fileId][manager] = authorized;
        emit FileManagerUpdated(fileId, manager, authorized);
    }

    /**
     * @notice Grants read access of a private file to another user.
     * @param fileId Unique file identifier.
     * @param user Recipient address.
     */
    function grantAccess(bytes32 fileId, address user) external override {
        FileMetadata storage file = _files[fileId];
        if (file.uploader != msg.sender && owner() != msg.sender && !_fileManagers[fileId][msg.sender]) {
            revert UnauthorizedAccess();
        }
        _accessPermissions[fileId][user] = true;
        emit AccessGranted(fileId, user);
    }

    /**
     * @notice Revokes read access of a private file from a user.
     * @param fileId Unique file identifier.
     * @param user Address to revoke.
     */
    function revokeAccess(bytes32 fileId, address user) external override {
        FileMetadata storage file = _files[fileId];
        if (file.uploader != msg.sender && owner() != msg.sender && !_fileManagers[fileId][msg.sender]) {
            revert UnauthorizedAccess();
        }
        _accessPermissions[fileId][user] = false;
        emit AccessRevoked(fileId, user);
    }

    /**
     * @notice Checks if a user has access to a file.
     */
    function hasAccess(bytes32 fileId, address user) external view override returns (bool) {
        FileMetadata memory file = _files[fileId];
        if (file.uploader == address(0)) return false;
        if (file.isPublic || file.uploader == user || _accessPermissions[fileId][user]) {
            return true;
        }
        return false;
    }

    /**
     * @notice Deletes file chunks and metadata, freeing stored space.
     */
    function deleteFile(bytes32 fileId) external override nonReentrant {
        FileMetadata storage file = _files[fileId];
        if (file.uploader == address(0)) {
            revert FileNotFound();
        }
        if (file.uploader != msg.sender && owner() != msg.sender) {
            revert UnauthorizedAccess();
        }

        uint256 chunkCount = file.chunkCount;
        uint256 freedBytes = file.fileSize;

        for (uint256 i = 0; i < chunkCount; i++) {
            delete _fileChunks[fileId][i];
        }

        if (totalBytesStored >= freedBytes) {
            totalBytesStored -= freedBytes;
        } else {
            totalBytesStored = 0;
        }

        if (totalFilesCount > 0) {
            totalFilesCount--;
        }

        delete _files[fileId];
        emit FileDeleted(fileId, msg.sender);
    }

    /**
     * @notice Returns all file IDs uploaded by a specific user.
     */
    function getUserFiles(address user) external view override returns (bytes32[] memory) {
        return _userFiles[user];
    }
}
