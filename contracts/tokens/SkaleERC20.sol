// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";

/**
 * @title SkaleERC20
 * @notice Standard mintable/burnable ERC20 representation for cross-chain bridged assets on SKALE sidechains.
 */
contract SkaleERC20 is ERC20, Ownable {
    uint8 private _customDecimals;
    mapping(address => bool) public isBridge;

    event BridgeUpdated(address indexed bridge, bool authorized);

    error UnauthorizedBridge();

    modifier onlyBridge() {
        if (!isBridge[msg.sender] && msg.sender != owner()) {
            revert UnauthorizedBridge();
        }
        _;
    }

    constructor(
        string memory name,
        string memory symbol,
        uint8 customDecimals_
    ) ERC20(name, symbol) Ownable(msg.sender) {
        _customDecimals = customDecimals_;
    }

    function decimals() public view virtual override returns (uint8) {
        return _customDecimals;
    }

    function setBridge(address bridge, bool authorized) external onlyOwner {
        isBridge[bridge] = authorized;
        emit BridgeUpdated(bridge, authorized);
    }

    function mint(address to, uint256 amount) external onlyBridge {
        _mint(to, amount);
    }

    function burn(address from, uint256 amount) external onlyBridge {
        _burn(from, amount);
    }
}
