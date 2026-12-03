// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Publicly mintable USD-denominated token for test networks.
contract TestUSD is ERC20 {
    error MintLimitExceeded();

    /// @notice Creates the test token.
    constructor() ERC20("Test USD", "tUSD") {}

    /// @notice Returns the six decimal places used by tUSD.
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// @notice Mints up to 1,000 tUSD per call.
    function mint(address to, uint256 amount) external {
        if (amount > 1_000e6) revert MintLimitExceeded();
        _mint(to, amount);
    }
}
