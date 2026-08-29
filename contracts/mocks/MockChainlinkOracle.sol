// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LinkTokenInterface} from "../interfaces/LinkTokenInterface.sol";

contract MockChainlinkOracle {
    LinkTokenInterface internal immutable linkToken;
    address public owner;

    struct Request {
        address callbackAddress;
        bytes4 callbackFunctionId;
        uint256 payment;
        bool fulfilled;
    }

    mapping(bytes32 => Request) public requests;

    event OracleRequest(
        bytes32 indexed specId,
        address requester,
        bytes32 requestId,
        uint256 payment,
        address callbackAddr,
        bytes4 callbackFunctionId,
        uint256 cancelExpiration,
        uint256 dataVersion,
        bytes data
    );

    event OracleFulfilled(bytes32 indexed requestId);
    event CancelOracleRequest(bytes32 indexed requestId);

    constructor(address _linkToken) {
        linkToken = LinkTokenInterface(_linkToken);
        owner = msg.sender;
    }

    modifier onlyOwner() {
        require(msg.sender == owner, "Only owner");
        _;
    }

    function onTokenTransfer(
        address /* sender */,
        uint256 /* amount */,
        bytes calldata data
    ) external {
        // Allow decoding standard oracleRequest
        if (data.length > 0) {
            (bool success, ) = address(this).delegatecall(data);
            if (!success) {
                // Try direct call
                (success, ) = address(this).call(data);
            }
        }
    }

    function oracleRequest(
        address sender,
        uint256 requestPrice,
        bytes32 specId,
        address callbackAddress,
        bytes4 callbackFunctionId,
        uint256 nonce,
        uint256 dataVersion,
        bytes calldata data
    ) external {
        bytes32 requestId = keccak256(abi.encodePacked(sender, nonce));
        requests[requestId] = Request({
            callbackAddress: callbackAddress,
            callbackFunctionId: callbackFunctionId,
            payment: requestPrice,
            fulfilled: false
        });

        emit OracleRequest(
            specId,
            sender,
            requestId,
            requestPrice,
            callbackAddress,
            callbackFunctionId,
            block.timestamp + 5 minutes,
            dataVersion,
            data
        );
    }

    function fulfillOracleRequest(
        bytes32 requestId,
        bytes calldata data
    ) external returns (bool) {
        Request memory req = requests[requestId];
        require(req.callbackAddress != address(0), "Request not found");
        require(!req.fulfilled, "Request already fulfilled");

        requests[requestId].fulfilled = true;

        (bool success, ) = req.callbackAddress.call(
            abi.encodePacked(req.callbackFunctionId, abi.encode(requestId), data)
        );
        require(success, "Fulfillment callback failed");

        emit OracleFulfilled(requestId);
        return true;
    }

    function fulfillOracleRequestUint256(
        bytes32 requestId,
        uint256 response
    ) external returns (bool) {
        Request memory req = requests[requestId];
        require(req.callbackAddress != address(0), "Request not found");
        require(!req.fulfilled, "Request already fulfilled");

        requests[requestId].fulfilled = true;

        bytes memory payload = abi.encodeWithSelector(
            req.callbackFunctionId,
            requestId,
            response
        );

        (bool success, ) = req.callbackAddress.call(payload);
        require(success, "Fulfillment callback failed");

        emit OracleFulfilled(requestId);
        return true;
    }

    function cancelOracleRequest(
        bytes32 requestId,
        uint256 payment,
        bytes4 /* callbackFunc */,
        uint256 /* expiration */
    ) external {
        Request memory req = requests[requestId];
        require(req.callbackAddress != address(0), "Request not found");
        require(!req.fulfilled, "Request already fulfilled");

        delete requests[requestId];
        linkToken.transfer(msg.sender, payment);
        emit CancelOracleRequest(requestId);
    }

    function withdrawLink(address to, uint256 amount) external onlyOwner {
        linkToken.transfer(to, amount);
    }
}
