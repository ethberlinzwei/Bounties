// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

library Chainlink {
    struct Request {
        bytes32 id;
        address callbackAddress;
        bytes4 callbackFunctionId;
        uint256 nonce;
        bytes buf;
    }

    function initialize(
        Request memory self,
        bytes32 _id,
        address _callbackAddress,
        bytes4 _callbackFunction
    ) internal pure returns (Chainlink.Request memory) {
        self.id = _id;
        self.callbackAddress = _callbackAddress;
        self.callbackFunctionId = _callbackFunction;
        return self;
    }

    function add(
        Request memory self,
        string memory _key,
        string memory _value
    ) internal pure {
        self.buf = abi.encodePacked(self.buf, _key, "=", _value, "&");
    }

    function addInt(
        Request memory self,
        string memory _key,
        int256 _value
    ) internal pure {
        self.buf = abi.encodePacked(self.buf, _key, "=", _value, "&");
    }

    function addUint(
        Request memory self,
        string memory _key,
        uint256 _value
    ) internal pure {
        self.buf = abi.encodePacked(self.buf, _key, "=", _value, "&");
    }
}
