// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "../interfaces/ISkaleTokenBridge.sol";
import "../interfaces/ISkaleMessageBridge.sol";
import "../interfaces/ISkaleReceiver.sol";
import "../tokens/SkaleERC20.sol";

/**
 * @title SkaleTokenBridge
 * @notice Bi-directional ERC20 token bridge utilizing the SKALE Message Bridge.
 * @dev Supports Lock-and-Mint on L1 -> SKALE, and Burn-and-Unlock on SKALE -> L1.
 */
contract SkaleTokenBridge is ISkaleTokenBridge, ISkaleReceiver, Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    bytes4 public constant ACTION_MINT = bytes4(keccak256("ACTION_MINT"));
    bytes4 public constant ACTION_UNLOCK = bytes4(keccak256("ACTION_UNLOCK"));

    ISkaleMessageBridge public immutable messageBridge;
    uint256 public immutable currentChainId;

    // Mapping: localToken => remoteToken on specific chain
    // (token => chainId => remoteToken)
    mapping(address => mapping(uint256 => address)) public remoteTokenMapping;
    
    // Mapping: remoteChainId => remoteBridgeAddress
    mapping(uint256 => address) public remoteBridgeContracts;

    // Custom Errors
    error InvalidBridge();
    error InvalidAmount();
    error InvalidRecipient();
    error InvalidTokenMapping();
    error UnauthorizedCaller();
    error InvalidAction();

    constructor(
        address _messageBridge,
        uint256 _currentChainId
    ) Ownable(msg.sender) {
        if (_messageBridge == address(0)) revert InvalidBridge();
        messageBridge = ISkaleMessageBridge(_messageBridge);
        currentChainId = _currentChainId;
    }

    /**
     * @notice Registers the counterpart bridge contract on a remote chain.
     */
    function setRemoteBridge(uint256 chainId, address bridgeAddress) external onlyOwner {
        if (bridgeAddress == address(0)) revert InvalidBridge();
        remoteBridgeContracts[chainId] = bridgeAddress;
    }

    /**
     * @notice Maps a local token to its counterpart on a remote chain.
     */
    function setTokenMapping(address localToken, uint256 targetChainId, address remoteToken) external onlyOwner {
        if (localToken == address(0) || remoteToken == address(0)) revert InvalidTokenMapping();
        remoteTokenMapping[localToken][targetChainId] = remoteToken;
    }

    /**
     * @notice Initiates cross-chain bridging of tokens (Locks local token, triggers remote mint/unlock).
     * @param token Local ERC20 token address.
     * @param amount Token amount to bridge.
     * @param targetChainId Destination chain ID.
     * @param receiver Recipient address on destination chain.
     */
    function bridgeTokens(
        address token,
        uint256 amount,
        uint256 targetChainId,
        address receiver
    ) external override nonReentrant returns (bytes32 messageId) {
        if (amount == 0) revert InvalidAmount();
        if (receiver == address(0)) revert InvalidRecipient();
        
        address remoteBridge = remoteBridgeContracts[targetChainId];
        if (remoteBridge == address(0)) revert InvalidBridge();

        address remoteToken = remoteTokenMapping[token][targetChainId];
        if (remoteToken == address(0)) revert InvalidTokenMapping();

        // Lock tokens in this bridge contract
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);

        bytes memory payload = abi.encode(ACTION_MINT, remoteToken, receiver, amount);

        messageId = messageBridge.dispatchMessage(targetChainId, remoteBridge, payload);

        emit TokensLocked(
            token,
            msg.sender,
            receiver,
            amount,
            targetChainId,
            messageBridge.getNextNonce(address(this), targetChainId)
        );
    }

    /**
     * @notice Burns sidechain SkaleERC20 tokens and triggers unlock of original assets on origin chain.
     * @param localSkaleToken Local SkaleERC20 token.
     * @param amount Token amount to burn and bridge back.
     * @param targetChainId Destination chain ID (e.g. Ethereum L1).
     * @param receiver Recipient address on destination chain.
     */
    function burnAndBridge(
        address localSkaleToken,
        uint256 amount,
        uint256 targetChainId,
        address receiver
    ) external nonReentrant returns (bytes32 messageId) {
        if (amount == 0) revert InvalidAmount();
        if (receiver == address(0)) revert InvalidRecipient();

        address remoteBridge = remoteBridgeContracts[targetChainId];
        if (remoteBridge == address(0)) revert InvalidBridge();

        address remoteToken = remoteTokenMapping[localSkaleToken][targetChainId];
        if (remoteToken == address(0)) revert InvalidTokenMapping();

        // Burn local sidechain tokens
        SkaleERC20(localSkaleToken).burn(msg.sender, amount);

        bytes memory payload = abi.encode(ACTION_UNLOCK, remoteToken, receiver, amount);

        messageId = messageBridge.dispatchMessage(targetChainId, remoteBridge, payload);

        emit TokensBurned(
            localSkaleToken,
            msg.sender,
            receiver,
            amount,
            targetChainId,
            messageBridge.getNextNonce(address(this), targetChainId)
        );
    }

    /**
     * @notice Callback invoked by SkaleMessageBridge upon verified interchain message delivery.
     */
    function onMessageReceived(
        bytes32 messageId,
        uint256 sourceChainId,
        address sourceSender,
        bytes calldata payload
    ) external override nonReentrant returns (bytes4) {
        if (msg.sender != address(messageBridge)) {
            revert UnauthorizedCaller();
        }
        if (sourceSender != remoteBridgeContracts[sourceChainId]) {
            revert UnauthorizedCaller();
        }

        (bytes4 action, address token, address receiver, uint256 amount) = abi.decode(
            payload,
            (bytes4, address, address, uint256)
        );

        if (action == ACTION_MINT) {
            // Mint sidechain tokens to receiver
            SkaleERC20(token).mint(receiver, amount);
            emit TokensMinted(token, receiver, amount, messageId);
        } else if (action == ACTION_UNLOCK) {
            // Unlock reserved tokens on mainnet/origin chain
            IERC20(token).safeTransfer(receiver, amount);
            emit TokensUnlocked(token, receiver, amount, messageId);
        } else {
            revert InvalidAction();
        }

        return ISkaleReceiver.onMessageReceived.selector;
    }
}
