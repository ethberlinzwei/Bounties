// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title ISkaleTokenBridge
 * @dev Interface for the SKALE Cross-Chain Token Bridge.
 */
interface ISkaleTokenBridge {
    event TokensLocked(
        address indexed token,
        address indexed sender,
        address indexed receiver,
        uint256 amount,
        uint256 targetChainId,
        uint256 nonce
    );

    event TokensMinted(
        address indexed token,
        address indexed receiver,
        uint256 amount,
        bytes32 messageId
    );

    event TokensBurned(
        address indexed token,
        address indexed sender,
        address indexed receiver,
        uint256 amount,
        uint256 targetChainId,
        uint256 nonce
    );

    event TokensUnlocked(
        address indexed token,
        address indexed receiver,
        uint256 amount,
        bytes32 messageId
    );

    function bridgeTokens(
        address token,
        uint256 amount,
        uint256 targetChainId,
        address receiver
    ) external returns (bytes32 messageId);
}
