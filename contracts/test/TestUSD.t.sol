// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";

import {TestUSD} from "../src/TestUSD.sol";

contract TestUSDTest is Test {
    TestUSD private _token;

    function setUp() public {
        _token = new TestUSD();
    }

    function testTokenMetadata() public view {
        assertEq(_token.name(), "Test USD");
        assertEq(_token.symbol(), "tUSD");
        assertEq(_token.decimals(), 6);
    }

    function testAnyoneCanMintUpTo1000TokensPerCall() public {
        address recipient = address(0xA11CE);
        vm.prank(address(0xB0B));
        _token.mint(recipient, 1_000e6);
        vm.prank(address(0xB02));
        _token.mint(recipient, 1_000e6);
        assertEq(_token.balanceOf(recipient), 2_000e6);
    }

    function testMintLimitRejectsOneBaseUnitOverCap() public {
        vm.expectRevert(TestUSD.MintLimitExceeded.selector);
        _token.mint(address(this), 1_000e6 + 1);
    }
}
