// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "../interfaces/ISkaleFileStorage.sol";
import "../interfaces/ISkaleMessageBridge.sol";
import "../interfaces/ISkaleReceiver.sol";

/**
 * @title SkaleScalableDApp
 * @notice Showcase high-performance dApp utilizing the entire SKALE decentralized stack:
 *         1. Smart Contract Scaling: Zero-gas / high-throughput batch operations & micro-transactions.
 *         2. On-Chain FileStorage: Direct decentralized file referencing, storage and permissioning.
 *         3. Interchain Message Transfer: Cross-chain state synchronization & settlement to Ethereum L1.
 */
contract SkaleScalableDApp is ISkaleReceiver, Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct MediaPublication {
        uint256 id;
        string title;
        bytes32 fileId;
        address creator;
        uint256 accessPrice;
        address paymentToken; // address(0) for native ETH, or ERC20
        uint256 totalPurchases;
        uint256 totalRevenue;
        uint256 createdAt;
        bool isActive;
    }

    ISkaleFileStorage public immutable fileStorage;
    ISkaleMessageBridge public immutable messageBridge;
    uint256 public immutable l1ChainId;
    address public l1SettlementContract;

    uint256 public nextPublicationId = 1;
    mapping(uint256 => MediaPublication) public publications;
    mapping(uint256 => mapping(address => bool)) public hasPurchased;
    mapping(address => uint256[]) private _creatorPublications;

    // Creator balances pending cross-chain settlement
    mapping(address => mapping(address => uint256)) public pendingCreatorSettlement;

    // Custom Errors
    error InvalidConfiguration();
    error PublicationNotFound();
    error PublicationInactive();
    error AlreadyPurchased();
    error InsufficientPayment();
    error Unauthorized();
    error BatchExecutionFailed(uint256 index, bytes reason);
    error NoPendingBalance();

    // Events
    event PublicationCreated(
        uint256 indexed publicationId,
        string title,
        bytes32 indexed fileId,
        address indexed creator,
        uint256 accessPrice,
        address paymentToken
    );
    event PublicationPurchased(
        uint256 indexed publicationId,
        address indexed buyer,
        uint256 pricePaid
    );
    event SettlementDispatched(
        address indexed creator,
        address indexed token,
        uint256 amount,
        uint256 indexed targetChainId,
        bytes32 messageId
    );
    event PublicationStatusUpdated(uint256 indexed publicationId, bool isActive);
    event BatchExecuted(address indexed executor, uint256 operationCount);

    constructor(
        address _fileStorage,
        address _messageBridge,
        uint256 _l1ChainId
    ) Ownable(msg.sender) {
        if (_fileStorage == address(0) || _messageBridge == address(0)) {
            revert InvalidConfiguration();
        }
        fileStorage = ISkaleFileStorage(_fileStorage);
        messageBridge = ISkaleMessageBridge(_messageBridge);
        l1ChainId = _l1ChainId;
    }

    function setL1SettlementContract(address _l1SettlementContract) external onlyOwner {
        if (_l1SettlementContract == address(0)) revert InvalidConfiguration();
        l1SettlementContract = _l1SettlementContract;
    }

    /**
     * @notice Registers a new publication backed by on-chain decentralized file storage.
     */
    function publishMedia(
        string calldata title,
        bytes32 fileId,
        uint256 accessPrice,
        address paymentToken
    ) external returns (uint256 publicationId) {
        // Verify that the file exists and caller is uploader/owner
        ISkaleFileStorage.FileMetadata memory meta = fileStorage.getFileMetadata(fileId);
        if (meta.uploader != msg.sender && !fileStorage.hasAccess(fileId, msg.sender)) {
            revert Unauthorized();
        }

        publicationId = nextPublicationId++;
        publications[publicationId] = MediaPublication({
            id: publicationId,
            title: title,
            fileId: fileId,
            creator: msg.sender,
            accessPrice: accessPrice,
            paymentToken: paymentToken,
            totalPurchases: 0,
            totalRevenue: 0,
            createdAt: block.timestamp,
            isActive: true
        });

        _creatorPublications[msg.sender].push(publicationId);

        emit PublicationCreated(publicationId, title, fileId, msg.sender, accessPrice, paymentToken);
    }

    /**
     * @notice Purchases access to a publication.
     */
    function purchaseAccess(uint256 publicationId) external payable nonReentrant {
        MediaPublication storage pub = publications[publicationId];
        if (pub.creator == address(0)) revert PublicationNotFound();
        if (!pub.isActive) revert PublicationInactive();
        if (hasPurchased[publicationId][msg.sender] || pub.creator == msg.sender) {
            revert AlreadyPurchased();
        }

        if (pub.accessPrice > 0) {
            if (pub.paymentToken == address(0)) {
                if (msg.value < pub.accessPrice) revert InsufficientPayment();
                pendingCreatorSettlement[pub.creator][address(0)] += pub.accessPrice;
                // Refund excess ETH if any
                if (msg.value > pub.accessPrice) {
                    (bool refundSuccess, ) = msg.sender.call{value: msg.value - pub.accessPrice}("");
                    require(refundSuccess, "Refund failed");
                }
            } else {
                IERC20(pub.paymentToken).safeTransferFrom(msg.sender, address(this), pub.accessPrice);
                pendingCreatorSettlement[pub.creator][pub.paymentToken] += pub.accessPrice;
            }
        }

        pub.totalPurchases++;
        pub.totalRevenue += pub.accessPrice;
        hasPurchased[publicationId][msg.sender] = true;

        // Grant on-chain file storage access to buyer
        try fileStorage.grantAccess(pub.fileId, msg.sender) {} catch {}

        emit PublicationPurchased(publicationId, msg.sender, pub.accessPrice);
    }

    /**
     * @notice Dispatches cross-chain revenue settlement to Ethereum L1 via SKALE Message Bridge.
     */
    function settleRevenueToL1(address token) external nonReentrant returns (bytes32 messageId) {
        if (l1SettlementContract == address(0)) revert InvalidConfiguration();
        
        uint256 amount = pendingCreatorSettlement[msg.sender][token];
        if (amount == 0) revert NoPendingBalance();

        pendingCreatorSettlement[msg.sender][token] = 0;

        // Payload instructs L1 settlement contract to release funds or record royalty attribution
        bytes memory payload = abi.encode(msg.sender, token, amount, block.timestamp);

        messageId = messageBridge.dispatchMessage(l1ChainId, l1SettlementContract, payload);

        emit SettlementDispatched(msg.sender, token, amount, l1ChainId, messageId);
    }

    /**
     * @notice High-throughput batch processing engine.
     * @dev Leverages SKALE's zero-gas architecture to execute hundreds of operations in a single atomic tx.
     */
    function batchExecute(bytes[] calldata calls) external nonReentrant returns (bytes[] memory results) {
        results = new bytes[](calls.length);

        for (uint256 i = 0; i < calls.length; i++) {
            (bool success, bytes memory result) = address(this).delegatecall(calls[i]);
            if (!success) {
                revert BatchExecutionFailed(i, result);
            }
            results[i] = result;
        }

        emit BatchExecuted(msg.sender, calls.length);
    }

    /**
     * @notice Handles incoming cross-chain messages from L1 (e.g. governance or content curation).
     */
    function onMessageReceived(
        bytes32 /* messageId */,
        uint256 sourceChainId,
        address sourceSender,
        bytes calldata payload
    ) external override nonReentrant returns (bytes4) {
        if (msg.sender != address(messageBridge)) revert Unauthorized();
        if (sourceChainId != l1ChainId || sourceSender != l1SettlementContract) {
            revert Unauthorized();
        }

        (uint256 publicationId, bool activeStatus) = abi.decode(payload, (uint256, bool));
        
        if (publications[publicationId].creator != address(0)) {
            publications[publicationId].isActive = activeStatus;
            emit PublicationStatusUpdated(publicationId, activeStatus);
        }

        return ISkaleReceiver.onMessageReceived.selector;
    }

    function getCreatorPublications(address creator) external view returns (uint256[] memory) {
        return _creatorPublications[creator];
    }
}
