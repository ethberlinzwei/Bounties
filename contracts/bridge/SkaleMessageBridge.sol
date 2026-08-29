// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import "../interfaces/ISkaleMessageBridge.sol";
import "../interfaces/ISkaleReceiver.sol";

/**
 * @title SkaleMessageBridge
 * @notice Production-grade Interchain Message Transfer Bridge connecting Ethereum Mainnet and SKALE Elastic Sidechains.
 * @dev Enforces multi-validator threshold ECDSA attestations, replay protection, and asynchronous callback execution.
 */
contract SkaleMessageBridge is ISkaleMessageBridge, Ownable, ReentrancyGuard {
    using ECDSA for bytes32;
    using MessageHashUtils for bytes32;

    uint256 public immutable currentChainId;
    
    // Mapping from (sender => targetChainId) => nextNonce
    mapping(address => mapping(uint256 => uint256)) private _nonces;

    // Processed incoming messages to prevent replay attacks
    mapping(bytes32 => bool) public override isMessageProcessed;

    // Validator set and threshold
    mapping(address => bool) public isValidator;
    address[] public validators;
    uint256 public validatorThreshold;

    // Custom Errors
    error InvalidChainId();
    error InvalidTargetContract();
    error MessageAlreadyProcessed();
    error InvalidSignatureCount();
    error ThresholdNotMet();
    error DuplicateOrUnorderedSignature();
    error InvalidValidatorSignature();
    error InvalidThreshold();
    error ValidatorAlreadyExists();
    error ValidatorNotFound();
    error InvalidParameters();

    event ValidatorAdded(address indexed validator);
    event ValidatorRemoved(address indexed validator);
    event ThresholdUpdated(uint256 newThreshold);

    constructor(
        uint256 _currentChainId,
        address[] memory _initialValidators,
        uint256 _initialThreshold
    ) Ownable(msg.sender) {
        if (_currentChainId == 0) revert InvalidChainId();
        if (_initialThreshold == 0 || _initialThreshold > _initialValidators.length) {
            revert InvalidThreshold();
        }

        currentChainId = _currentChainId;
        validatorThreshold = _initialThreshold;

        for (uint256 i = 0; i < _initialValidators.length; i++) {
            address val = _initialValidators[i];
            if (val == address(0) || isValidator[val]) revert InvalidValidatorSignature();
            isValidator[val] = true;
            validators.push(val);
            emit ValidatorAdded(val);
        }
    }

    /**
     * @notice Dispatches an interchain message to a target chain contract.
     * @param targetChainId Destination chain ID (e.g. SKALE sidechain or Ethereum Mainnet).
     * @param targetContract Target contract on the destination chain.
     * @param payload Encoded call data/message body.
     */
    function dispatchMessage(
        uint256 targetChainId,
        address targetContract,
        bytes calldata payload
    ) external payable override nonReentrant returns (bytes32 messageId) {
        if (targetChainId == 0 || targetChainId == currentChainId) {
            revert InvalidChainId();
        }
        if (targetContract == address(0)) {
            revert InvalidTargetContract();
        }

        uint256 nonce = _nonces[msg.sender][targetChainId]++;
        
        messageId = computeMessageId(
            currentChainId,
            targetChainId,
            msg.sender,
            targetContract,
            nonce,
            payload
        );

        emit MessageDispatched(
            messageId,
            currentChainId,
            targetChainId,
            msg.sender,
            targetContract,
            nonce,
            payload
        );
    }

    /**
     * @notice Executes an incoming message attested by the SKALE validator network.
     * @param message Full message structure.
     * @param validatorSignatures Array of validator ECDSA signatures (must be ordered and strictly unique).
     */
    function executeMessage(
        Message calldata message,
        bytes[] calldata validatorSignatures
    ) external override nonReentrant {
        if (message.targetChainId != currentChainId) {
            revert InvalidChainId();
        }
        if (message.targetContract == address(0)) {
            revert InvalidTargetContract();
        }
        if (isMessageProcessed[message.messageId]) {
            revert MessageAlreadyProcessed();
        }

        bytes32 expectedId = computeMessageId(
            message.sourceChainId,
            message.targetChainId,
            message.sender,
            message.targetContract,
            message.nonce,
            message.payload
        );

        if (expectedId != message.messageId) {
            revert InvalidParameters();
        }

        // Verify validator threshold signatures
        verifySignatures(message.messageId, validatorSignatures);

        // Mark as processed before execution to prevent reentrancy replay
        isMessageProcessed[message.messageId] = true;

        // Dispatch call to target contract
        bool success;
        bytes memory returnData;

        // Try calling onMessageReceived
        (success, returnData) = message.targetContract.call(
            abi.encodeWithSelector(
                ISkaleReceiver.onMessageReceived.selector,
                message.messageId,
                message.sourceChainId,
                message.sender,
                message.payload
            )
        );

        emit MessageExecuted(message.messageId, success, returnData);
    }

    /**
     * @notice Verifies cryptographic validator signatures against the messageId.
     */
    function verifySignatures(bytes32 messageId, bytes[] calldata signatures) public view {
        if (signatures.length < validatorThreshold) {
            revert ThresholdNotMet();
        }

        bytes32 ethSignedHash = messageId.toEthSignedMessageHash();
        address lastSigner = address(0);
        uint256 validCount = 0;

        for (uint256 i = 0; i < signatures.length; i++) {
            address signer = ethSignedHash.recover(signatures[i]);
            
            // Signatures must be strictly increasing in address value to prevent duplicates
            if (signer <= lastSigner) {
                revert DuplicateOrUnorderedSignature();
            }
            if (!isValidator[signer]) {
                revert InvalidValidatorSignature();
            }

            lastSigner = signer;
            validCount++;
        }

        if (validCount < validatorThreshold) {
            revert ThresholdNotMet();
        }
    }

    /**
     * @notice Computes deterministic messageId.
     */
    function computeMessageId(
        uint256 sourceChainId,
        uint256 targetChainId,
        address sender,
        address targetContract,
        uint256 nonce,
        bytes memory payload
    ) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                sourceChainId,
                targetChainId,
                sender,
                targetContract,
                nonce,
                keccak256(payload)
            )
        );
    }

    function getNextNonce(address sender, uint256 targetChainId) external view override returns (uint256) {
        return _nonces[sender][targetChainId];
    }

    function addValidator(address validator) external onlyOwner {
        if (validator == address(0) || isValidator[validator]) revert ValidatorAlreadyExists();
        isValidator[validator] = true;
        validators.push(validator);
        emit ValidatorAdded(validator);
    }

    function removeValidator(address validator) external onlyOwner {
        if (!isValidator[validator]) revert ValidatorNotFound();
        isValidator[validator] = false;
        
        for (uint256 i = 0; i < validators.length; i++) {
            if (validators[i] == validator) {
                validators[i] = validators[validators.length - 1];
                validators.pop();
                break;
            }
        }

        if (validatorThreshold > validators.length) {
            validatorThreshold = validators.length;
            emit ThresholdUpdated(validatorThreshold);
        }

        emit ValidatorRemoved(validator);
    }

    function setThreshold(uint256 newThreshold) external onlyOwner {
        if (newThreshold == 0 || newThreshold > validators.length) revert InvalidThreshold();
        validatorThreshold = newThreshold;
        emit ThresholdUpdated(newThreshold);
    }

    function getValidators() external view returns (address[] memory) {
        return validators;
    }
}
