// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

import {IACPHook} from "./interfaces/IACPHook.sol";
import {IERC8183} from "./interfaces/IERC8183.sol";

/// @notice ERC-8183 job escrow with an optional hook per job.
contract AgenticCommerce is IERC8183, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    error InvalidJob();
    error Unauthorized();
    error InvalidStatus();
    error InvalidEvaluator();
    error InvalidExpiry();
    error InvalidProvider();
    error InvalidBudget();
    error BudgetMismatch();
    error NotExpired();
    error InvalidHook();
    error InvalidPaymentToken();

    uint256 private constant HOOK_GAS = 700_000;

    /// @inheritdoc IERC8183
    address public immutable paymentToken;

    /// @notice Number of jobs created, including terminal jobs.
    uint256 public jobCount;

    mapping(uint256 jobId => Job) private _jobs;

    /// @notice Sets the token used for every job.
    constructor(address token) {
        if (token == address(0)) revert InvalidPaymentToken();
        paymentToken = token;
    }

    /// @notice Creates an Open job and returns its zero-based ID.
    function createJob(
        address provider,
        address evaluator,
        uint256 expiredAt,
        string calldata description,
        address hook
    ) external returns (uint256 jobId) {
        if (evaluator == address(0)) revert InvalidEvaluator();
        if (expiredAt <= block.timestamp) revert InvalidExpiry();

        jobId = jobCount;
        unchecked {
            ++jobCount;
        }
        Job storage job = _jobs[jobId];
        job.client = msg.sender;
        job.provider = provider;
        job.evaluator = evaluator;
        job.hook = hook;
        job.expiredAt = expiredAt;
        job.description = description;
        emit JobCreated(jobId, msg.sender, provider, evaluator, expiredAt);
    }

    /// @notice Lets the client fill an Open job's vacant provider slot.
    function setProvider(uint256 jobId, address provider, bytes calldata optParams) external nonReentrant {
        Job storage job = _job(jobId);
        if (msg.sender != job.client) revert Unauthorized();
        if (job.status != Status.Open) revert InvalidStatus();
        if (job.provider != address(0) || provider == address(0)) revert InvalidProvider();

        bytes memory data = abi.encode(uint256(uint160(provider)), optParams);
        bytes memory input = _beforeAction(job.hook, jobId, data);
        job.provider = provider;
        emit ProviderSet(jobId, provider);
        _afterAction(job.hook, input);
    }

    /// @notice Lets the client or provider set the budget while the job is Open.
    function setBudget(uint256 jobId, uint256 amount, bytes calldata optParams) external nonReentrant {
        Job storage job = _job(jobId);
        if (msg.sender != job.client && msg.sender != job.provider) revert Unauthorized();
        if (job.status != Status.Open) revert InvalidStatus();

        bytes memory data = abi.encode(amount, optParams);
        bytes memory input = _beforeAction(job.hook, jobId, data);
        job.budget = amount;
        emit BudgetSet(jobId, amount);
        _afterAction(job.hook, input);
    }

    /// @notice Escrows the agreed budget from the client.
    function fund(uint256 jobId, uint256 expectedBudget, bytes calldata optParams) external nonReentrant {
        Job storage job = _job(jobId);
        if (msg.sender != job.client) revert Unauthorized();
        if (job.status != Status.Open) revert InvalidStatus();
        uint256 budget = job.budget;
        if (budget == 0) revert InvalidBudget();
        if (job.provider == address(0)) revert InvalidProvider();
        if (budget != expectedBudget) revert BudgetMismatch();

        bytes memory input = _beforeAction(job.hook, jobId, optParams);
        job.status = Status.Funded;
        IERC20(paymentToken).safeTransferFrom(msg.sender, address(this), budget);
        emit JobFunded(jobId, msg.sender, budget);
        _afterAction(job.hook, input);
    }

    /// @notice Records the provider's deliverable reference and opens evaluation.
    function submit(uint256 jobId, bytes32 deliverable, bytes calldata optParams) external nonReentrant {
        Job storage job = _job(jobId);
        if (msg.sender != job.provider) revert Unauthorized();
        if (job.status != Status.Funded) revert InvalidStatus();

        bytes memory data = abi.encode(uint256(deliverable), optParams);
        bytes memory input = _beforeAction(job.hook, jobId, data);
        job.status = Status.Submitted;
        emit JobSubmitted(jobId, msg.sender, deliverable);
        _afterAction(job.hook, input);
    }

    /// @notice Releases the full budget to the provider on evaluator approval.
    function complete(uint256 jobId, bytes32 reason, bytes calldata optParams) external nonReentrant {
        Job storage job = _job(jobId);
        if (msg.sender != job.evaluator) revert Unauthorized();
        if (job.status != Status.Submitted) revert InvalidStatus();

        bytes memory data = abi.encode(uint256(reason), optParams);
        bytes memory input = _beforeAction(job.hook, jobId, data);
        job.status = Status.Completed;
        address provider = job.provider;
        uint256 budget = job.budget;
        IERC20(paymentToken).safeTransfer(provider, budget);
        emit JobCompleted(jobId, msg.sender, reason);
        emit PaymentReleased(jobId, provider, budget);
        _afterAction(job.hook, input);
    }

    /// @notice Cancels an Open job or lets the evaluator reject and refund an escrowed job.
    function reject(uint256 jobId, bytes32 reason, bytes calldata optParams) external nonReentrant {
        Job storage job = _job(jobId);
        Status status = job.status;
        bool escrowed = _isEscrowed(status);
        if (status != Status.Open && !escrowed) revert InvalidStatus();
        if (msg.sender != (escrowed ? job.evaluator : job.client)) revert Unauthorized();

        bytes memory data = abi.encode(uint256(reason), optParams);
        bytes memory input = _beforeAction(job.hook, jobId, data);
        job.status = Status.Rejected;
        if (escrowed) _refund(jobId, job);
        emit JobRejected(jobId, msg.sender, reason);
        _afterAction(job.hook, input);
    }

    /// @notice Refunds an expired Funded or Submitted job without consulting its hook.
    function claimRefund(uint256 jobId) external nonReentrant {
        Job storage job = _job(jobId);
        if (!_isEscrowed(job.status)) revert InvalidStatus();
        if (block.timestamp < job.expiredAt) revert NotExpired();

        job.status = Status.Expired;
        _refund(jobId, job);
        emit JobExpired(jobId);
    }

    /// @notice Returns the job data for an existing ID.
    function getJob(uint256 jobId) external view returns (Job memory) {
        return _job(jobId);
    }

    function _reentrancyGuardStorageSlot() internal pure override returns (bytes32) {
        // This contract reserves transient slot zero for the guard.
        return bytes32(0);
    }

    function _job(uint256 jobId) private view returns (Job storage job) {
        if (jobId >= jobCount) revert InvalidJob();
        return _jobs[jobId];
    }

    function _isEscrowed(Status status) private pure returns (bool) {
        return status == Status.Funded || status == Status.Submitted;
    }

    function _refund(uint256 jobId, Job storage job) private {
        address client = job.client;
        uint256 budget = job.budget;
        IERC20(paymentToken).safeTransfer(client, budget);
        emit Refunded(jobId, client, budget);
    }

    function _beforeAction(address hook, uint256 jobId, bytes memory data) private returns (bytes memory input) {
        if (hook == address(0)) return bytes("");
        if (hook.code.length == 0) revert InvalidHook();

        input = abi.encodeCall(IACPHook.beforeAction, (jobId, msg.sig, data));
        _callHook(hook, input);
    }

    function _afterAction(address hook, bytes memory input) private {
        if (hook == address(0)) return;

        // Reuse the encoded arguments. The callbacks differ only in the first four bytes.
        bytes4 callback = IACPHook.afterAction.selector;
        assembly ("memory-safe") {
            let start := add(input, 32)
            mstore(start, or(callback, and(mload(start), shr(32, not(0)))))
        }
        _callHook(hook, input);
    }

    function _callHook(address hook, bytes memory input) private {
        assembly ("memory-safe") {
            // Hooks have no return value. Copy return data only to bubble a revert.
            if iszero(call(HOOK_GAS, hook, 0, add(input, 32), mload(input), 0, 0)) {
                let ptr := mload(0x40)
                returndatacopy(ptr, 0, returndatasize())
                revert(ptr, returndatasize())
            }
        }
    }
}
