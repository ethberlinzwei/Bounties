// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title ISkaleReceiver
 * @dev Interface for contracts designed to receive cross-chain messages from SKALE Message Bridge.
 */
interface ISkaleReceiver {
    function onMessageReceived(
        bytes32 messageId,
        uint256 sourceChainId,
        address sourceSender,
        bytes calldata payload
    ) external returns (bytes4);
}
