// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IACPHook} from "./IACPHook.sol";

/// @title Pay-on-pass market hook for ERC-8183
/// @notice One hook contract serves every job of one ERC-8183 core contract.
///         It adds three market rules on top of the core escrow:
///         1. Public lowest-price bidding. Bids are placed on-chain and visible. A bid is accepted only if it is
///            strictly lower than the current best (ties go to the earlier bid). After the deadline the client can
///            only set the best bidder as provider and the best bid as budget.
///         2. Hidden tests. The client commits to hidden tests when bidding opens and reveals them after delivery.
///            The evaluator cannot complete a job until the tests are revealed or the reveal window has passed.
///         3. Public artifacts. The task package, the delivery, the hidden tests and the evaluation report are
///            emitted as event data, and their keccak256 hashes are checked against the on-chain references.
///
/// Flow (all core calls go through the ERC-8183 contract, which calls this hook):
///   client   createJob(provider=0, evaluator, expiredAt, description, hook=this)
///   client   setBudget(jobId, maxBudget, abi.encode(OpenParams))        -> bidding opens, TaskPosted
///   workers  placeBid(jobId, amount)                                     -> BidPlaced (direct call on the hook)
///   client   setProvider(jobId, bestBidder, "")                         -> allowed only after the deadline
///   client   setBudget(jobId, bestBid, "")                              -> must equal the best bid
///   client   fund(jobId, bestBid, "")
///   provider submit(jobId, keccak256(delivery), delivery)              -> DeliveryPublished
///   client   revealHiddenTests(jobId, salt, hiddenTests)                -> HiddenTestsRevealed (direct call)
///   evaluator complete|reject(jobId, keccak256(report), report)        -> ReportPublished
interface IPayOnPassHook is IACPHook {
    /// @notice Decoded from setBudget optParams when bidding opens.
    struct OpenParams {
        uint64 bidDeadline; // unix seconds; bids accepted while block.timestamp < bidDeadline
        uint64 revealWindow; // seconds after submit during which the client may reveal hidden tests
        bytes32 hiddenCommit; // keccak256(abi.encode(keccak256(hiddenTests), salt))
        bytes taskPackage; // UTF-8 JSON, schema "aem.task/0"
    }

    struct Market {
        uint256 maxBudget;
        uint256 bestBid; // 0 when there is no bid
        address bestBidder;
        uint64 bidDeadline;
        uint64 revealWindow;
        uint64 submittedAt; // 0 until submit
        bool opened; // bidding was opened through setBudget
        bool awarded; // provider was set to the best bidder
        bool revealed;
        bytes32 hiddenCommit;
        bytes32 packageHash;
        bytes32 hiddenTestsHash; // keccak256(hiddenTests) once revealed
    }

    event TaskPosted(
        uint256 indexed jobId,
        address indexed client,
        uint256 maxBudget,
        uint64 bidDeadline,
        uint64 revealWindow,
        bytes32 hiddenCommit,
        bytes32 packageHash,
        bytes taskPackage
    );
    event BidPlaced(uint256 indexed jobId, address indexed bidder, uint256 amount);
    event BidWon(uint256 indexed jobId, address indexed provider, uint256 amount);
    event DeliveryPublished(uint256 indexed jobId, address indexed provider, bytes32 deliverable, bytes delivery);
    event HiddenTestsRevealed(uint256 indexed jobId, bytes32 hiddenTestsHash, bytes32 salt, bytes hiddenTests);
    event ReportPublished(uint256 indexed jobId, address indexed evaluator, bool completed, bytes32 reason, bytes report);

    /// @notice The ERC-8183 core contract this hook serves. Only it may call beforeAction/afterAction.
    function core() external view returns (address);

    /// @notice Place a public bid. Reverts unless bidding is open, block.timestamp < bidDeadline,
    ///         0 < amount <= maxBudget, amount < bestBid (or no bid yet), and the caller is neither client nor evaluator.
    function placeBid(uint256 jobId, uint256 amount) external;

    /// @notice Client reveals hidden tests after submit and before submittedAt + revealWindow.
    ///         Reverts unless keccak256(abi.encode(keccak256(hiddenTests), salt)) == hiddenCommit.
    function revealHiddenTests(uint256 jobId, bytes32 salt, bytes calldata hiddenTests) external;

    function getMarket(uint256 jobId) external view returns (Market memory);

    /// @notice submittedAt + revealWindow, or 0 before submit.
    function revealDeadline(uint256 jobId) external view returns (uint256);
}
