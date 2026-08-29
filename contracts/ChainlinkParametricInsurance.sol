// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ChainlinkClient, Chainlink} from "./chainlink/ChainlinkClient.sol";
import {AggregatorV3Interface} from "./interfaces/AggregatorV3Interface.sol";
import {AutomationCompatibleInterface} from "./interfaces/AutomationCompatibleInterface.sol";
import {LinkTokenInterface} from "./interfaces/LinkTokenInterface.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/**
 * @title ChainlinkParametricInsurance
 * @notice A decentralized parametric flight & weather delay insurance protocol powered by Chainlink Oracles,
 *         Price Feeds, and Automation Keepers.
 * @dev Demonstrates end-to-end Chainlink request-response lifecycle, dynamic action based on oracle response,
 *      underwriting liquidity pool, USD price conversion, and automated keeper execution.
 */
contract ChainlinkParametricInsurance is
    ChainlinkClient,
    AutomationCompatibleInterface,
    ReentrancyGuard,
    Ownable,
    Pausable
{
    using Chainlink for Chainlink.Request;

    enum PolicyStatus {
        Active,
        CheckingOracle,
        ClaimApproved,
        ClaimDenied,
        Cancelled
    }

    struct Policy {
        uint256 id;
        address payable holder;
        string flightCode;
        uint256 departureTimestamp;
        uint256 delayThresholdMinutes;
        uint256 premiumPaid;
        uint256 maxPayoutWei;
        bool isUsdDenominated;
        uint256 usdPayoutTarget; // 8 decimals USD (e.g. 500 * 10^8 = $500)
        PolicyStatus status;
        uint256 delayMinutesReported;
        bytes32 oracleRequestId;
        uint256 createdAt;
        uint256 resolvedAt;
    }

    // Oracle Configuration
    bytes32 public jobId;
    uint256 public oracleFee;
    AggregatorV3Interface public ethUsdPriceFeed;
    uint256 public priceFeedMaxAge = 24 hours;

    // Liquidity & Accounting
    uint256 public totalLiquidity;
    uint256 public reservedLiquidity;
    uint256 public totalShares;
    mapping(address => uint256) public lpShares;

    // Policy Storage
    uint256 public policyCount;
    mapping(uint256 => Policy) public policies;
    mapping(bytes32 => uint256) public requestIdToPolicyId;
    uint256[] public activePolicyIds;

    // Events
    event LiquidityDeposited(address indexed provider, uint256 amountEth, uint256 sharesMinted);
    event LiquidityWithdrawn(address indexed provider, uint256 amountEth, uint256 sharesBurned);
    event PolicyCreated(
        uint256 indexed policyId,
        address indexed holder,
        string flightCode,
        uint256 departureTimestamp,
        uint256 delayThresholdMinutes,
        uint256 premiumPaid,
        uint256 maxPayoutWei,
        bool isUsdDenominated,
        uint256 usdPayoutTarget
    );
    event FlightStatusRequested(
        uint256 indexed policyId,
        bytes32 indexed requestId,
        string flightCode,
        uint256 departureTimestamp
    );
    event PolicyPayoutDisbursed(
        uint256 indexed policyId,
        address indexed holder,
        uint256 payoutAmountWei,
        uint256 delayMinutesReported
    );
    event PolicyResolvedNoPayout(
        uint256 indexed policyId,
        address indexed holder,
        uint256 delayMinutesReported
    );
    event PolicyCancelled(uint256 indexed policyId, address indexed holder, uint256 refundedPremium);
    event OracleConfigUpdated(address oracle, bytes32 jobId, uint256 fee);
    event PriceFeedUpdated(address priceFeed);

    // Custom Errors
    error InvalidConfiguration();
    error InsufficientPayment(uint256 sent, uint256 required);
    error InsufficientVaultLiquidity(uint256 available, uint256 requested);
    error PolicyNotFound(uint256 policyId);
    error PolicyNotActive(uint256 policyId, PolicyStatus status);
    error FlightNotDeparted(uint256 departureTimestamp, uint256 currentTimestamp);
    error UnauthorizedHolder(address caller, address holder);
    error FlightAlreadyDeparted(uint256 departureTimestamp, uint256 currentTimestamp);
    error InvalidOracleResponse(bytes32 requestId);
    error InvalidPriceFeedData();
    error StalePriceFeedData(uint256 updatedAt, uint256 maxAge);
    error ZeroAmount();

    constructor(
        address _linkToken,
        address _oracle,
        bytes32 _jobId,
        uint256 _oracleFee,
        address _priceFeed
    ) Ownable(msg.sender) {
        if (_linkToken == address(0) || _oracle == address(0) || _priceFeed == address(0)) {
            revert InvalidConfiguration();
        }
        setChainlinkToken(_linkToken);
        setChainlinkOracle(_oracle);
        jobId = _jobId;
        oracleFee = _oracleFee;
        ethUsdPriceFeed = AggregatorV3Interface(_priceFeed);
    }

    // ==========================================
    // LIQUIDITY PROVIDER (LP) VAULT
    // ==========================================

    /**
     * @notice Deposit ETH into the underwriting pool to earn policy premiums.
     */
    function depositLiquidity() external payable nonReentrant whenNotPaused returns (uint256 shares) {
        if (msg.value == 0) revert ZeroAmount();

        if (totalShares == 0 || totalLiquidity == 0) {
            shares = msg.value;
        } else {
            shares = (msg.value * totalShares) / totalLiquidity;
        }

        totalShares += shares;
        lpShares[msg.sender] += shares;
        totalLiquidity += msg.value;

        emit LiquidityDeposited(msg.sender, msg.value, shares);
    }

    /**
     * @notice Withdraw available (unreserved) liquidity and earned yield.
     * @param shares Amount of LP shares to burn.
     */
    function withdrawLiquidity(uint256 shares) external nonReentrant returns (uint256 amountEth) {
        if (shares == 0) revert ZeroAmount();
        if (lpShares[msg.sender] < shares) revert InsufficientVaultLiquidity(lpShares[msg.sender], shares);

        amountEth = (shares * totalLiquidity) / totalShares;
        uint256 availableLiquidity = totalLiquidity - reservedLiquidity;
        if (amountEth > availableLiquidity) {
            revert InsufficientVaultLiquidity(availableLiquidity, amountEth);
        }

        lpShares[msg.sender] -= shares;
        totalShares -= shares;
        totalLiquidity -= amountEth;

        (bool success, ) = payable(msg.sender).call{value: amountEth}("");
        require(success, "ETH transfer failed");

        emit LiquidityWithdrawn(msg.sender, amountEth, shares);
    }

    /**
     * @notice Returns total available unreserved liquidity in wei.
     */
    function getAvailableLiquidity() external view returns (uint256) {
        if (totalLiquidity < reservedLiquidity) return 0;
        return totalLiquidity - reservedLiquidity;
    }

    // ==========================================
    // POLICY MANAGEMENT
    // ==========================================

    /**
     * @notice Purchase a parametric flight delay insurance policy with ETH.
     * @param flightCode The unique flight identifier (e.g., "LH1829").
     * @param departureTimestamp Scheduled departure unix timestamp.
     * @param delayThresholdMinutes Delay in minutes that triggers automatic payout (e.g. 120).
     * @param maxPayoutWei Maximum ETH payout guaranteed if delay threshold is met.
     * @param isUsdDenominated If true, calculates dynamic ETH payout based on USD target at settlement.
     * @param usdPayoutTarget Target payout in USD (8 decimals) if USD-denominated.
     */
    function purchasePolicy(
        string calldata flightCode,
        uint256 departureTimestamp,
        uint256 delayThresholdMinutes,
        uint256 maxPayoutWei,
        bool isUsdDenominated,
        uint256 usdPayoutTarget
    ) external payable nonReentrant whenNotPaused returns (uint256 policyId) {
        if (departureTimestamp <= block.timestamp) {
            revert FlightAlreadyDeparted(departureTimestamp, block.timestamp);
        }
        if (delayThresholdMinutes == 0 || maxPayoutWei == 0) {
            revert InvalidConfiguration();
        }

        // Expected premium calculation: 5% of max payout
        uint256 requiredPremium = (maxPayoutWei * 5) / 100;
        if (msg.value < requiredPremium) {
            revert InsufficientPayment(msg.value, requiredPremium);
        }

        // Ensure the liquidity pool has enough unreserved capacity
        uint256 available = totalLiquidity >= reservedLiquidity ? totalLiquidity - reservedLiquidity : 0;
        if (maxPayoutWei > available + msg.value) {
            revert InsufficientVaultLiquidity(available + msg.value, maxPayoutWei);
        }

        // Premium is added to liquidity pool; payout amount is reserved
        totalLiquidity += msg.value;
        reservedLiquidity += maxPayoutWei;

        policyCount++;
        policyId = policyCount;

        policies[policyId] = Policy({
            id: policyId,
            holder: payable(msg.sender),
            flightCode: flightCode,
            departureTimestamp: departureTimestamp,
            delayThresholdMinutes: delayThresholdMinutes,
            premiumPaid: msg.value,
            maxPayoutWei: maxPayoutWei,
            isUsdDenominated: isUsdDenominated,
            usdPayoutTarget: usdPayoutTarget,
            status: PolicyStatus.Active,
            delayMinutesReported: 0,
            oracleRequestId: bytes32(0),
            createdAt: block.timestamp,
            resolvedAt: 0
        });

        activePolicyIds.push(policyId);

        emit PolicyCreated(
            policyId,
            msg.sender,
            flightCode,
            departureTimestamp,
            delayThresholdMinutes,
            msg.value,
            maxPayoutWei,
            isUsdDenominated,
            usdPayoutTarget
        );
    }

    /**
     * @notice Cancel policy prior to flight departure and get 90% premium refunded.
     */
    function cancelPolicy(uint256 policyId) external nonReentrant {
        Policy storage policy = policies[policyId];
        if (policy.id == 0) revert PolicyNotFound(policyId);
        if (policy.status != PolicyStatus.Active) revert PolicyNotActive(policyId, policy.status);
        if (policy.holder != msg.sender) revert UnauthorizedHolder(msg.sender, policy.holder);
        if (block.timestamp >= policy.departureTimestamp) {
            revert FlightAlreadyDeparted(policy.departureTimestamp, block.timestamp);
        }

        policy.status = PolicyStatus.Cancelled;
        policy.resolvedAt = block.timestamp;
        reservedLiquidity -= policy.maxPayoutWei;

        uint256 refund = (policy.premiumPaid * 90) / 100;
        totalLiquidity -= refund;

        _removeActivePolicy(policyId);

        (bool success, ) = policy.holder.call{value: refund}("");
        require(success, "Refund transfer failed");

        emit PolicyCancelled(policyId, msg.sender, refund);
    }

    // ==========================================
    // CHAINLINK ORACLE REQUEST & FULFILLMENT
    // ==========================================

    /**
     * @notice Requests flight delay data from Chainlink oracle for an eligible policy.
     * @param policyId The policy ID to settle.
     */
    function requestPolicySettlement(uint256 policyId) public nonReentrant whenNotPaused returns (bytes32 requestId) {
        Policy storage policy = policies[policyId];
        if (policy.id == 0) revert PolicyNotFound(policyId);
        if (policy.status != PolicyStatus.Active) revert PolicyNotActive(policyId, policy.status);
        if (block.timestamp < policy.departureTimestamp) {
            revert FlightNotDeparted(policy.departureTimestamp, block.timestamp);
        }

        policy.status = PolicyStatus.CheckingOracle;

        Chainlink.Request memory req = buildChainlinkRequest(
            jobId,
            address(this),
            this.fulfillFlightStatus.selector
        );

        req.add("get", "https://api.aviation-edge.com/v2/public/flights");
        req.add("flightNumber", policy.flightCode);
        req.add("path", "departure,delay");
        req.addInt("times", 1);

        requestId = sendChainlinkRequest(req, oracleFee);

        policy.oracleRequestId = requestId;
        requestIdToPolicyId[requestId] = policyId;

        emit FlightStatusRequested(
            policyId,
            requestId,
            policy.flightCode,
            policy.departureTimestamp
        );
    }

    /**
     * @notice Chainlink oracle callback function receiving flight delay data and triggering automated action.
     * @param _requestId The ID of the oracle request.
     * @param _delayMinutes Delay in minutes reported by off-chain flight oracle.
     */
    function fulfillFlightStatus(
        bytes32 _requestId,
        uint256 _delayMinutes
    ) external recordChainlinkFulfillment(_requestId) nonReentrant {
        uint256 policyId = requestIdToPolicyId[_requestId];
        Policy storage policy = policies[policyId];
        if (policy.id == 0) revert InvalidOracleResponse(_requestId);

        policy.delayMinutesReported = _delayMinutes;
        policy.resolvedAt = block.timestamp;

        _removeActivePolicy(policyId);

        if (_delayMinutes >= policy.delayThresholdMinutes) {
            // AUTOMATED ACTION: Claim Approved -> Disburse Instant Payout
            policy.status = PolicyStatus.ClaimApproved;

            uint256 payoutAmount = policy.maxPayoutWei;
            if (policy.isUsdDenominated && policy.usdPayoutTarget > 0) {
                uint256 ethPriceUsd = getLatestEthUsdPrice();
                // usdPayoutTarget (8 decimals), ethPriceUsd (8 decimals) -> wei (18 decimals)
                uint256 calculatedPayout = (policy.usdPayoutTarget * 1e26) / (ethPriceUsd * 1e8);
                if (calculatedPayout < policy.maxPayoutWei) {
                    payoutAmount = calculatedPayout;
                }
            }

            // Adjust vault balances
            reservedLiquidity -= policy.maxPayoutWei;
            totalLiquidity -= payoutAmount;

            (bool success, ) = policy.holder.call{value: payoutAmount}("");
            require(success, "Payout transfer failed");

            emit PolicyPayoutDisbursed(policyId, policy.holder, payoutAmount, _delayMinutes);
        } else {
            // AUTOMATED ACTION: Claim Denied -> Free Reserved Liquidity to LP Vault
            policy.status = PolicyStatus.ClaimDenied;
            reservedLiquidity -= policy.maxPayoutWei;

            emit PolicyResolvedNoPayout(policyId, policy.holder, _delayMinutes);
        }
    }

    // ==========================================
    // CHAINLINK AUTOMATION (KEEPERS)
    // ==========================================

    /**
     * @notice Evaluates if any active policies require oracle settlement.
     */
    function checkUpkeep(
        bytes calldata /* checkData */
    ) external view override returns (bool upkeepNeeded, bytes memory performData) {
        uint256 count = 0;
        uint256 len = activePolicyIds.length;

        for (uint256 i = 0; i < len; i++) {
            uint256 pId = activePolicyIds[i];
            Policy storage p = policies[pId];
            if (p.status == PolicyStatus.Active && block.timestamp >= p.departureTimestamp) {
                count++;
            }
        }

        if (count > 0 && LinkTokenInterface(getChainlinkToken()).balanceOf(address(this)) >= oracleFee * count) {
            uint256[] memory readyPolicyIds = new uint256[](count);
            uint256 idx = 0;
            for (uint256 i = 0; i < len; i++) {
                uint256 pId = activePolicyIds[i];
                Policy storage p = policies[pId];
                if (p.status == PolicyStatus.Active && block.timestamp >= p.departureTimestamp) {
                    readyPolicyIds[idx] = pId;
                    idx++;
                }
            }
            return (true, abi.encode(readyPolicyIds));
        }

        return (false, "");
    }

    /**
     * @notice Keeper execution callback that triggers oracle requests for ready policies.
     */
    function performUpkeep(bytes calldata performData) external override {
        uint256[] memory policyIds = abi.decode(performData, (uint256[]));
        for (uint256 i = 0; i < policyIds.length; i++) {
            uint256 pId = policyIds[i];
            Policy storage p = policies[pId];
            if (p.status == PolicyStatus.Active && block.timestamp >= p.departureTimestamp) {
                if (LinkTokenInterface(getChainlinkToken()).balanceOf(address(this)) >= oracleFee) {
                    requestPolicySettlement(pId);
                }
            }
        }
    }

    // ==========================================
    // CHAINLINK PRICE FEED HELPER
    // ==========================================

    /**
     * @notice Fetch the latest ETH/USD price from Chainlink Price Feed with staleness validation.
     * @return price ETH price in USD with 8 decimals (e.g., 3000 * 10^8 = $3,000.00).
     */
    function getLatestEthUsdPrice() public view returns (uint256 price) {
        (
            uint80 roundId,
            int256 answer,
            ,
            uint256 updatedAt,
            uint80 answeredInRound
        ) = ethUsdPriceFeed.latestRoundData();

        if (answer <= 0) revert InvalidPriceFeedData();
        if (updatedAt == 0 || answeredInRound < roundId) revert InvalidPriceFeedData();
        if (block.timestamp - updatedAt > priceFeedMaxAge) {
            revert StalePriceFeedData(updatedAt, priceFeedMaxAge);
        }

        return uint256(answer);
    }

    // ==========================================
    // INTERNAL HELPERS & ADMIN
    // ==========================================

    function _removeActivePolicy(uint256 policyId) internal {
        uint256 len = activePolicyIds.length;
        for (uint256 i = 0; i < len; i++) {
            if (activePolicyIds[i] == policyId) {
                activePolicyIds[i] = activePolicyIds[len - 1];
                activePolicyIds.pop();
                break;
            }
        }
    }

    function getActivePolicyCount() external view returns (uint256) {
        return activePolicyIds.length;
    }

    function getActivePolicyIds() external view returns (uint256[] memory) {
        return activePolicyIds;
    }

    function getPolicy(uint256 policyId) external view returns (Policy memory) {
        return policies[policyId];
    }

    function updateOracleConfig(
        address _oracle,
        bytes32 _jobId,
        uint256 _fee
    ) external onlyOwner {
        if (_oracle == address(0)) revert InvalidConfiguration();
        setChainlinkOracle(_oracle);
        jobId = _jobId;
        oracleFee = _fee;
        emit OracleConfigUpdated(_oracle, _jobId, _fee);
    }

    function updatePriceFeed(address _priceFeed) external onlyOwner {
        if (_priceFeed == address(0)) revert InvalidConfiguration();
        ethUsdPriceFeed = AggregatorV3Interface(_priceFeed);
        emit PriceFeedUpdated(_priceFeed);
    }

    function setPriceFeedMaxAge(uint256 _maxAge) external onlyOwner {
        if (_maxAge == 0) revert InvalidConfiguration();
        priceFeedMaxAge = _maxAge;
    }

    function withdrawLink(address to, uint256 amount) external onlyOwner {
        LinkTokenInterface(getChainlinkToken()).transfer(to, amount);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    receive() external payable {
        totalLiquidity += msg.value;
    }
}
