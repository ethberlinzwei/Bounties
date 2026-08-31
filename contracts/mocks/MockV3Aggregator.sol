// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AggregatorV3Interface} from "../interfaces/AggregatorV3Interface.sol";

contract MockV3Aggregator is AggregatorV3Interface {
    uint8 public override decimals;
    string public override description;
    uint256 public override version = 1;

    uint80 private _latestRoundId;
    int256 private _latestAnswer;
    uint256 private _latestTimestamp;

    mapping(uint80 => int256) private _answers;
    mapping(uint80 => uint256) private _timestamps;

    event AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt);

    constructor(uint8 _decimals, int256 _initialAnswer, string memory _desc) {
        decimals = _decimals;
        description = _desc;
        updateAnswer(_initialAnswer);
    }

    function updateAnswer(int256 _answer) public {
        _latestRoundId++;
        _latestAnswer = _answer;
        _latestTimestamp = block.timestamp;
        _answers[_latestRoundId] = _answer;
        _timestamps[_latestRoundId] = block.timestamp;
        emit AnswerUpdated(_answer, _latestRoundId, block.timestamp);
    }

    function updateRoundData(
        uint80 _roundId,
        int256 _answer,
        uint256 _timestamp,
        uint256 /* _startedAt */
    ) public {
        _latestRoundId = _roundId;
        _latestAnswer = _answer;
        _latestTimestamp = _timestamp;
        _answers[_roundId] = _answer;
        _timestamps[_roundId] = _timestamp;
        emit AnswerUpdated(_answer, _roundId, _timestamp);
    }

    function getRoundData(
        uint80 _roundId
    )
        external
        view
        override
        returns (
            uint80 roundId,
            int256 answer,
            uint256 startedAt,
            uint256 updatedAt,
            uint80 answeredInRound
        )
    {
        return (_roundId, _answers[_roundId], _timestamps[_roundId], _timestamps[_roundId], _roundId);
    }

    function latestRoundData()
        external
        view
        override
        returns (
            uint80 roundId,
            int256 answer,
            uint256 startedAt,
            uint256 updatedAt,
            uint80 answeredInRound
        )
    {
        return (_latestRoundId, _latestAnswer, _latestTimestamp, _latestTimestamp, _latestRoundId);
    }
}
