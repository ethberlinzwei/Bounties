// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title ISkaleMessageBridge
 * @dev Interface for the SKALE Interchain Message Bridge.
 */
interface ISkaleMessageBridge {
    struct Message {
        bytes32 messageId;
        uint256 sourceChainId;
        uint256 targetChainId;
        address sender;
        address targetContract;
        uint256 nonce;
        bytes payload;
    }

    event MessageDispatched(
        bytes32 indexed messageId,
        uint256 indexed sourceChainId,
        uint256 indexed targetChainId,
        address sender,
        address targetContract,
        uint256 nonce,
        bytes payload
    );

    event MessageExecuted(
        bytes32 indexed messageId,
        bool success,
        bytes returnData
    );

    function dispatchMessage(
        uint256 targetChainId,
        address targetContract,
        bytes calldata payload
    ) external payable returns (bytes32 messageId);

    function executeMessage(
        Message calldata message,
        bytes[] calldata validatorSignatures
    ) external;

    function isMessageProcessed(bytes32 messageId) external view returns (bool);
    function getNextNonce(address sender, uint256 targetChainId) external view returns (uint256);
}
