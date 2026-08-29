// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "../interfaces/ISkaleMessageBridge.sol";
import "../interfaces/ISkaleReceiver.sol";

/**
 * @title L1SettlementReceiver
 * @notice Receives settled royalty & publisher payouts on Ethereum Mainnet (L1) from SKALE Sidechain.
 */
contract L1SettlementReceiver is ISkaleReceiver, Ownable, ReentrancyGuard {
    ISkaleMessageBridge public immutable messageBridge;
    uint256 public immutable skaleChainId;
    address public skaleDAppContract;

    struct SettlementRecord {
        address creator;
        address token;
        uint256 amount;
        uint256 timestamp;
    }

    SettlementRecord[] public settlements;
    mapping(address => uint256) public totalSettledForCreator;

    event SettlementReceived(
        bytes32 indexed messageId,
        address indexed creator,
        address indexed token,
        uint256 amount,
        uint256 timestamp
    );

    error Unauthorized();
    error InvalidConfiguration();

    constructor(
        address _messageBridge,
        uint256 _skaleChainId
    ) Ownable(msg.sender) {
        if (_messageBridge == address(0)) revert InvalidConfiguration();
        messageBridge = ISkaleMessageBridge(_messageBridge);
        skaleChainId = _skaleChainId;
    }

    function setSkaleDAppContract(address _skaleDAppContract) external onlyOwner {
        if (_skaleDAppContract == address(0)) revert InvalidConfiguration();
        skaleDAppContract = _skaleDAppContract;
    }

    function onMessageReceived(
        bytes32 messageId,
        uint256 sourceChainId,
        address sourceSender,
        bytes calldata payload
    ) external override nonReentrant returns (bytes4) {
        if (msg.sender != address(messageBridge)) revert Unauthorized();
        if (sourceChainId != skaleChainId || sourceSender != skaleDAppContract) {
            revert Unauthorized();
        }

        (address creator, address token, uint256 amount, uint256 timestamp) = abi.decode(
            payload,
            (address, address, uint256, uint256)
        );

        settlements.push(SettlementRecord({
            creator: creator,
            token: token,
            amount: amount,
            timestamp: timestamp
        }));

        totalSettledForCreator[creator] += amount;

        emit SettlementReceived(messageId, creator, token, amount, timestamp);

        return ISkaleReceiver.onMessageReceived.selector;
    }

    function getSettlementsCount() external view returns (uint256) {
        return settlements.length;
    }
}
