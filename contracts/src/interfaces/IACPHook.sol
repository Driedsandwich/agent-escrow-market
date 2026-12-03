// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title ERC-8183 hook interface (IACPHook)
/// @notice `data` encoding per selector (ERC-8183 text):
///   setProvider: abi.encode(address provider, bytes optParams)
///   setBudget:   abi.encode(uint256 amount, bytes optParams)
///   fund:        optParams (raw bytes)
///   submit:      abi.encode(bytes32 deliverable, bytes optParams)
///   complete:    abi.encode(bytes32 reason, bytes optParams)
///   reject:      abi.encode(bytes32 reason, bytes optParams)
/// claimRefund is never hooked.
interface IACPHook {
    function beforeAction(uint256 jobId, bytes4 selector, bytes calldata data) external;

    function afterAction(uint256 jobId, bytes4 selector, bytes calldata data) external;
}
