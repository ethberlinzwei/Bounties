// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LinkTokenInterface} from "../interfaces/LinkTokenInterface.sol";
import {Chainlink} from "./Chainlink.sol";

interface ChainlinkOracleInterface {
    function oracleRequest(
        address sender,
        uint256 requestPrice,
        bytes32 specId,
        address callbackAddress,
        bytes4 callbackFunctionId,
        uint256 nonce,
        uint256 dataVersion,
        bytes calldata data
    ) external;

    function cancelOracleRequest(
        bytes32 requestId,
        uint256 payment,
        bytes4 callbackFunc,
        uint256 expiration
    ) external;
}

abstract contract ChainlinkClient {
    using Chainlink for Chainlink.Request;

    LinkTokenInterface internal linkToken;
    address internal oracleAddress;
    uint256 private requestCount = 1;
    mapping(bytes32 => address) private pendingRequests;

    event ChainlinkRequested(bytes32 indexed id);
    event ChainlinkFulfilled(bytes32 indexed id);
    event ChainlinkCancelled(bytes32 indexed id);

    error UnauthorizedOracleCallback(bytes32 requestId, address caller);
    error InsufficientLinkBalance(uint256 available, uint256 required);

    modifier recordChainlinkFulfillment(bytes32 _requestId) {
        if (pendingRequests[_requestId] != msg.sender) {
            revert UnauthorizedOracleCallback(_requestId, msg.sender);
        }
        delete pendingRequests[_requestId];
        emit ChainlinkFulfilled(_requestId);
        _;
    }

    function setChainlinkToken(address _link) internal {
        linkToken = LinkTokenInterface(_link);
    }

    function setChainlinkOracle(address _oracle) internal {
        oracleAddress = _oracle;
    }

    function getChainlinkToken() public view returns (address) {
        return address(linkToken);
    }

    function getChainlinkOracle() public view returns (address) {
        return oracleAddress;
    }

    function buildChainlinkRequest(
        bytes32 _specId,
        address _callbackAddress,
        bytes4 _callbackFunction
    ) internal returns (Chainlink.Request memory req) {
        req.initialize(_specId, _callbackAddress, _callbackFunction);
        req.nonce = requestCount;
        requestCount += 1;
        return req;
    }

    function sendChainlinkRequest(
        Chainlink.Request memory _req,
        uint256 _payment
    ) internal returns (bytes32) {
        return sendChainlinkRequestTo(oracleAddress, _req, _payment);
    }

    function sendChainlinkRequestTo(
        address _oracle,
        Chainlink.Request memory _req,
        uint256 _payment
    ) internal returns (bytes32 requestId) {
        uint256 currentBalance = linkToken.balanceOf(address(this));
        if (currentBalance < _payment) {
            revert InsufficientLinkBalance(currentBalance, _payment);
        }

        requestId = keccak256(abi.encodePacked(address(this), _req.nonce));
        _req.id = requestId;
        pendingRequests[requestId] = _oracle;
        emit ChainlinkRequested(requestId);

        // Transfer LINK and call oracleRequest
        linkToken.transferAndCall(
            _oracle,
            _payment,
            abi.encodeWithSelector(
                ChainlinkOracleInterface.oracleRequest.selector,
                address(this),
                _payment,
                _req.id,
                _req.callbackAddress,
                _req.callbackFunctionId,
                _req.nonce,
                1,
                _req.buf
            )
        );

        return requestId;
    }

    function cancelChainlinkRequest(
        bytes32 _requestId,
        uint256 _payment,
        bytes4 _callbackFunc,
        uint256 _expiration
    ) internal {
        address oracle = pendingRequests[_requestId];
        delete pendingRequests[_requestId];
        emit ChainlinkCancelled(_requestId);
        ChainlinkOracleInterface(oracle).cancelOracleRequest(
            _requestId,
            _payment,
            _callbackFunc,
            _expiration
        );
    }
}
