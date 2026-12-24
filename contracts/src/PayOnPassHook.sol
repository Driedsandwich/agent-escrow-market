// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {IERC8183} from "./interfaces/IERC8183.sol";
import {IPayOnPassHook} from "./interfaces/IPayOnPassHook.sol";

/// @notice Lowest-price bidding and artifact publication for one ERC-8183 core.
contract PayOnPassHook is IPayOnPassHook {
    error OnlyCore();
    error InvalidCore();
    error Unauthorized();
    error InvalidStatus();
    error InvalidProvider();
    error InvalidOpening();
    error BiddingNotOpen();
    error BiddingClosed();
    error BiddingInProgress();
    error InvalidBid();
    error InvalidAward();
    error IncorrectBudget();
    error ArtifactTooLarge();
    error HashMismatch();
    error AlreadyRevealed();
    error RevealWindowClosed();
    error RevealWindowActive();
    error SubmitTooLate();

    uint256 private constant MAX_ARTIFACT_BYTES = 12_000;
    uint256 private constant MAX_REPORT_BYTES = 4_000;
    /// @dev Minimum time for the evaluator between the end of the reveal window and expiry.
    uint256 private constant JUDGE_WINDOW = 30;

    /// @inheritdoc IPayOnPassHook
    address public immutable core;

    mapping(uint256 jobId => Market) private _markets;

    /// @notice Binds the hook to the core that owns its jobs.
    constructor(address coreAddress) {
        if (coreAddress == address(0)) revert InvalidCore();
        core = coreAddress;
    }

    modifier onlyCore() {
        if (msg.sender != core) revert OnlyCore();
        _;
    }

    /// @notice Applies market rules before the core transitions the job.
    function beforeAction(uint256 jobId, bytes4 selector, bytes calldata data) external onlyCore {
        Market storage market = _markets[jobId];
        if (selector == IERC8183.setBudget.selector) {
            _setBudget(jobId, market, data);
        } else if (selector == IERC8183.setProvider.selector) {
            address provider = abi.decode(data, (address));
            if (!market.opened) revert BiddingNotOpen();
            if (block.timestamp < market.bidDeadline) revert BiddingInProgress();
            if (market.bestBid == 0 || provider != market.bestBidder) revert InvalidAward();
        } else if (selector == IERC8183.fund.selector) {
            if (!market.awarded) revert InvalidAward();
            if (_job(jobId).budget != market.bestBid) revert IncorrectBudget();
        } else if (selector == IERC8183.submit.selector) {
            _submit(jobId, market, data);
        } else if (selector == IERC8183.complete.selector || selector == IERC8183.reject.selector) {
            _publishReport(jobId, market, selector == IERC8183.complete.selector, data);
        }
    }

    /// @notice Records the award after the core sets the provider.
    function afterAction(uint256 jobId, bytes4 selector, bytes calldata) external onlyCore {
        if (selector == IERC8183.setProvider.selector) {
            Market storage market = _markets[jobId];
            market.awarded = true;
            emit BidWon(jobId, market.bestBidder, market.bestBid);
        }
    }

    /// @inheritdoc IPayOnPassHook
    function placeBid(uint256 jobId, uint256 amount) external {
        Market storage market = _markets[jobId];
        IERC8183.Job memory job = _job(jobId);
        if (job.status != IERC8183.Status.Open) revert InvalidStatus();
        if (!market.opened || market.awarded) revert BiddingNotOpen();
        if (block.timestamp >= market.bidDeadline) revert BiddingClosed();
        if (msg.sender == job.client || msg.sender == job.evaluator) revert Unauthorized();
        if (amount == 0 || amount > market.maxBudget || (market.bestBid != 0 && amount >= market.bestBid)) {
            revert InvalidBid();
        }

        market.bestBid = amount;
        market.bestBidder = msg.sender;
        emit BidPlaced(jobId, msg.sender, amount);
    }

    /// @inheritdoc IPayOnPassHook
    function revealHiddenTests(uint256 jobId, bytes32 salt, bytes calldata hiddenTests) external {
        IERC8183.Job memory job = _job(jobId);
        Market storage market = _markets[jobId];
        if (msg.sender != job.client) revert Unauthorized();
        if (job.status != IERC8183.Status.Submitted) revert InvalidStatus();
        if (market.revealed) revert AlreadyRevealed();
        if (block.timestamp >= _revealDeadline(market)) revert RevealWindowClosed();
        if (hiddenTests.length > MAX_ARTIFACT_BYTES) revert ArtifactTooLarge();

        bytes32 hiddenTestsHash = keccak256(hiddenTests);
        if (keccak256(abi.encode(hiddenTestsHash, salt)) != market.hiddenCommit) revert HashMismatch();

        market.hiddenTestsHash = hiddenTestsHash;
        market.revealed = true;
        emit HiddenTestsRevealed(jobId, hiddenTestsHash, salt, hiddenTests);
    }

    /// @notice Returns the market state, with default values until bidding opens.
    function getMarket(uint256 jobId) external view returns (Market memory) {
        return _markets[jobId];
    }

    /// @inheritdoc IPayOnPassHook
    function revealDeadline(uint256 jobId) external view returns (uint256) {
        return _revealDeadline(_markets[jobId]);
    }

    function _setBudget(uint256 jobId, Market storage market, bytes calldata data) private {
        (uint256 amount, bytes memory params) = abi.decode(data, (uint256, bytes));
        if (market.opened) {
            if (!market.awarded) revert BiddingInProgress();
            if (amount != market.bestBid) revert IncorrectBudget();
            return;
        }

        OpenParams memory opening = abi.decode(params, (OpenParams));
        IERC8183.Job memory job = _job(jobId);
        if (job.provider != address(0)) revert InvalidProvider();
        if (
            opening.bidDeadline <= block.timestamp || opening.revealWindow == 0 || amount == 0
                || job.expiredAt <= uint256(opening.bidDeadline) + opening.revealWindow + JUDGE_WINDOW
        ) revert InvalidOpening();
        if (opening.taskPackage.length > MAX_ARTIFACT_BYTES) revert ArtifactTooLarge();

        bytes32 packageHash = keccak256(opening.taskPackage);
        market.maxBudget = amount;
        market.bidDeadline = opening.bidDeadline;
        market.revealWindow = opening.revealWindow;
        market.hiddenCommit = opening.hiddenCommit;
        market.packageHash = packageHash;
        market.opened = true;
        emit TaskPosted(
            jobId,
            job.client,
            amount,
            opening.bidDeadline,
            opening.revealWindow,
            opening.hiddenCommit,
            packageHash,
            opening.taskPackage
        );
    }

    function _submit(uint256 jobId, Market storage market, bytes calldata data) private {
        (bytes32 deliverable, bytes memory delivery) = abi.decode(data, (bytes32, bytes));
        if (delivery.length > MAX_ARTIFACT_BYTES) revert ArtifactTooLarge();
        if (keccak256(delivery) != deliverable) revert HashMismatch();
        // Leave the whole reveal window and time to judge, so a refund cannot race the reveal or the verdict.
        if (block.timestamp + market.revealWindow + JUDGE_WINDOW >= _job(jobId).expiredAt) revert SubmitTooLate();

        market.submittedAt = SafeCast.toUint64(block.timestamp);
        emit DeliveryPublished(jobId, market.bestBidder, deliverable, delivery);
    }

    function _publishReport(uint256 jobId, Market storage market, bool completed, bytes calldata data) private {
        (bytes32 reason, bytes memory report) = abi.decode(data, (bytes32, bytes));
        IERC8183.Job memory job = _job(jobId);
        if (report.length > MAX_REPORT_BYTES) revert ArtifactTooLarge();
        // Open jobs can be cancelled with no report.
        if ((job.status != IERC8183.Status.Open || report.length != 0) && keccak256(report) != reason) {
            revert HashMismatch();
        }
        if (completed && !market.revealed && block.timestamp < _revealDeadline(market)) {
            revert RevealWindowActive();
        }

        emit ReportPublished(jobId, job.evaluator, completed, reason, report);
    }

    function _job(uint256 jobId) private view returns (IERC8183.Job memory) {
        return IERC8183(core).getJob(jobId);
    }

    function _revealDeadline(Market storage market) private view returns (uint256) {
        uint256 submittedAt = market.submittedAt;
        return submittedAt == 0 ? 0 : submittedAt + market.revealWindow;
    }
}
