// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console2} from "forge-std/Script.sol";

import {AgenticCommerce} from "../src/AgenticCommerce.sol";
import {PayOnPassHook} from "../src/PayOnPassHook.sol";
import {TestUSD} from "../src/TestUSD.sol";

contract DeployLocal is Script {
    /// @notice Deploys the test token, escrow and market hook from the supplied Foundry signer.
    function run() external {
        vm.startBroadcast();
        TestUSD token = new TestUSD();
        AgenticCommerce commerce = new AgenticCommerce(address(token));
        PayOnPassHook hook = new PayOnPassHook(address(commerce));
        vm.stopBroadcast();

        console2.log("TestUSD", address(token));
        console2.log("AgenticCommerce", address(commerce));
        console2.log("PayOnPassHook", address(hook));
    }
}
