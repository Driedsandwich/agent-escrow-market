// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

interface IERC20ForMarket {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @notice Rehearsal fixture that takes a budget from the requester.
contract MarketStandIn {
    IERC20ForMarket public immutable token;
    mapping(address requester => uint256 amount) public funded;

    constructor(address paymentToken) {
        token = IERC20ForMarket(paymentToken);
    }

    function fundTask(uint256 amount) external {
        require(token.transferFrom(msg.sender, address(this), amount), "funding failed");
        funded[msg.sender] += amount;
    }
}
