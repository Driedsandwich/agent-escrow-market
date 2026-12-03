// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

import {AgenticCommerce} from "../src/AgenticCommerce.sol";
import {TestUSD} from "../src/TestUSD.sol";
import {IACPHook} from "../src/interfaces/IACPHook.sol";
import {IERC8183} from "../src/interfaces/IERC8183.sol";

contract RecordingHook is IACPHook {
    error Blocked();

    event Callback(bool indexed before, uint256 indexed jobId, bytes4 indexed selector, bytes data);

    IERC8183 private immutable _core;
    bool private _blockBefore;
    bool private _blockAfter;
    bool private _tryReentry;

    constructor(IERC8183 core) {
        _core = core;
    }

    function blockCallbacks(bool before, bool after_) external {
        _blockBefore = before;
        _blockAfter = after_;
    }

    function enableReentry() external {
        _tryReentry = true;
    }

    function beforeAction(uint256 jobId, bytes4 selector, bytes calldata data) external {
        require(msg.sender == address(_core));
        require(gasleft() <= 700_000 && gasleft() > 690_000);
        if (_blockBefore) revert Blocked();
        if (_tryReentry) _core.fund(jobId, 0, "");
        emit Callback(true, jobId, selector, data);
    }

    function afterAction(uint256 jobId, bytes4 selector, bytes calldata data) external {
        require(msg.sender == address(_core));
        require(gasleft() <= 700_000 && gasleft() > 690_000);
        if (_blockAfter) revert Blocked();
        emit Callback(false, jobId, selector, data);
    }
}

contract AgenticCommerceTest is Test {
    address private constant CLIENT = address(0xA11CE);
    address private constant WORKER = address(0xB0B);
    address private constant EVALUATOR = address(0xE1);
    address private constant ANYONE = address(0xA);
    uint256 private constant BUDGET = 25e6;
    uint256 private constant INITIAL_BALANCE = 100e6;
    uint256 private constant EXPIRY = 10_000;
    bytes32 private constant DELIVERABLE = keccak256("delivery");
    bytes32 private constant REASON = keccak256("report");

    AgenticCommerce private _core;
    TestUSD private _token;

    function setUp() public {
        vm.warp(1_000);
        _token = new TestUSD();
        _core = new AgenticCommerce(address(_token));
        _token.mint(CLIENT, INITIAL_BALANCE);
        vm.prank(CLIENT);
        _token.approve(address(_core), INITIAL_BALANCE);
    }

    function testCreateStoresJobAndEmitsEvent() public {
        vm.expectEmit(address(_core));
        emit IERC8183.JobCreated(0, CLIENT, address(0), EVALUATOR, EXPIRY);
        uint256 first = _create(address(0), address(0));
        uint256 second = _create(WORKER, address(0));
        assertEq(first, 0);
        assertEq(second, 1);
        assertEq(_core.jobCount(), 2);
        assertEq(_core.paymentToken(), address(_token));

        IERC8183.Job memory job = _core.getJob(first);
        assertEq(job.client, CLIENT);
        assertEq(job.provider, address(0));
        assertEq(job.evaluator, EVALUATOR);
        assertEq(job.hook, address(0));
        assertEq(job.expiredAt, EXPIRY);
        assertEq(job.budget, 0);
        assertEq(job.description, "Normalize dates");
        _assertStatus(first, IERC8183.Status.Open);
    }

    function testCreateRejectsZeroEvaluator() public {
        vm.prank(CLIENT);
        vm.expectRevert(AgenticCommerce.InvalidEvaluator.selector);
        _core.createJob(WORKER, address(0), EXPIRY, "", address(0));
    }

    function testCreateRequiresFutureExpiry() public {
        vm.prank(CLIENT);
        vm.expectRevert(AgenticCommerce.InvalidExpiry.selector);
        _core.createJob(WORKER, EVALUATOR, block.timestamp, "", address(0));
    }

    function testGetAndMutationsRejectUnknownJob() public {
        vm.expectRevert(AgenticCommerce.InvalidJob.selector);
        _core.getJob(0);
        vm.expectRevert(AgenticCommerce.InvalidJob.selector);
        _core.setBudget(0, BUDGET, "");
    }

    function testSetProviderEmitsEventAndCannotReplaceProvider() public {
        uint256 id = _create(address(0), address(0));
        vm.expectEmit(address(_core));
        emit IERC8183.ProviderSet(id, WORKER);
        vm.prank(CLIENT);
        _core.setProvider(id, WORKER, "");
        assertEq(_core.getJob(id).provider, WORKER);

        vm.prank(CLIENT);
        vm.expectRevert(AgenticCommerce.InvalidProvider.selector);
        _core.setProvider(id, ANYONE, "");
    }

    function testSetProviderRequiresClient() public {
        uint256 id = _create(address(0), address(0));
        vm.prank(WORKER);
        vm.expectRevert(AgenticCommerce.Unauthorized.selector);
        _core.setProvider(id, WORKER, "");
    }

    function testSetProviderRejectsZero() public {
        uint256 id = _create(address(0), address(0));
        vm.prank(CLIENT);
        vm.expectRevert(AgenticCommerce.InvalidProvider.selector);
        _core.setProvider(id, address(0), "");
    }

    function testSetProviderRequiresOpen() public {
        uint256 id = _create(address(0), address(0));
        vm.startPrank(CLIENT);
        _core.reject(id, bytes32(0), "");
        vm.expectRevert(AgenticCommerce.InvalidStatus.selector);
        _core.setProvider(id, WORKER, "");
        vm.stopPrank();
    }

    function testSetBudgetByProviderAndClient() public {
        uint256 id = _create(WORKER, address(0));
        vm.expectEmit(address(_core));
        emit IERC8183.BudgetSet(id, BUDGET);
        vm.prank(WORKER);
        _core.setBudget(id, BUDGET, "");
        assertEq(_core.getJob(id).budget, BUDGET);

        vm.prank(CLIENT);
        _core.setBudget(id, 0, "");
        assertEq(_core.getJob(id).budget, 0);
    }

    function testSetBudgetRejectsOtherCallers() public {
        uint256 id = _create(WORKER, address(0));
        vm.prank(EVALUATOR);
        vm.expectRevert(AgenticCommerce.Unauthorized.selector);
        _core.setBudget(id, BUDGET, "");
    }

    function testSetBudgetRequiresOpen() public {
        uint256 id = _funded(address(0));
        vm.prank(WORKER);
        vm.expectRevert(AgenticCommerce.InvalidStatus.selector);
        _core.setBudget(id, BUDGET, "");
    }

    function testFundRequiresClient() public {
        uint256 id = _priced(WORKER, address(0));
        vm.prank(WORKER);
        vm.expectRevert(AgenticCommerce.Unauthorized.selector);
        _core.fund(id, BUDGET, "");
    }

    function testFundRequiresOpen() public {
        uint256 id = _funded(address(0));
        vm.prank(CLIENT);
        vm.expectRevert(AgenticCommerce.InvalidStatus.selector);
        _core.fund(id, BUDGET, "");
    }

    function testFundRequiresPositiveBudget() public {
        uint256 id = _create(WORKER, address(0));
        vm.prank(CLIENT);
        vm.expectRevert(AgenticCommerce.InvalidBudget.selector);
        _core.fund(id, 0, "");
    }

    function testFundRequiresProvider() public {
        uint256 id = _priced(address(0), address(0));
        vm.prank(CLIENT);
        vm.expectRevert(AgenticCommerce.InvalidProvider.selector);
        _core.fund(id, BUDGET, "");
    }

    function testFundRejectsChangedBudget() public {
        uint256 id = _priced(WORKER, address(0));
        vm.prank(WORKER);
        _core.setBudget(id, BUDGET + 1, "");
        vm.prank(CLIENT);
        vm.expectRevert(AgenticCommerce.BudgetMismatch.selector);
        _core.fund(id, BUDGET, "");
        assertEq(_token.balanceOf(address(_core)), 0);
    }

    function testTokenPullRevertLeavesJobOpen() public {
        uint256 id = _priced(WORKER, address(0));
        vm.startPrank(CLIENT);
        _token.approve(address(_core), 0);
        vm.expectRevert();
        _core.fund(id, BUDGET, "");
        vm.stopPrank();
        _assertStatus(id, IERC8183.Status.Open);
        assertEq(_token.balanceOf(address(_core)), 0);
    }

    function testSubmitRequiresProvider() public {
        uint256 id = _funded(address(0));
        vm.prank(CLIENT);
        vm.expectRevert(AgenticCommerce.Unauthorized.selector);
        _core.submit(id, DELIVERABLE, "");
    }

    function testSubmitRequiresFunded() public {
        uint256 id = _priced(WORKER, address(0));
        vm.prank(WORKER);
        vm.expectRevert(AgenticCommerce.InvalidStatus.selector);
        _core.submit(id, DELIVERABLE, "");
    }

    function testCompleteRequiresEvaluator() public {
        uint256 id = _submitted(address(0));
        vm.prank(CLIENT);
        vm.expectRevert(AgenticCommerce.Unauthorized.selector);
        _core.complete(id, REASON, "");
    }

    function testCompleteRequiresSubmitted() public {
        uint256 id = _funded(address(0));
        vm.prank(EVALUATOR);
        vm.expectRevert(AgenticCommerce.InvalidStatus.selector);
        _core.complete(id, REASON, "");
    }

    function testCoreEmitsLifecycleAndPaysFullBudget() public {
        uint256 id = _priced(WORKER, address(0));
        vm.expectEmit(address(_core));
        emit IERC8183.JobFunded(id, CLIENT, BUDGET);
        vm.prank(CLIENT);
        _core.fund(id, BUDGET, "");
        _assertStatus(id, IERC8183.Status.Funded);
        assertEq(_token.balanceOf(address(_core)), BUDGET);
        assertEq(_token.balanceOf(CLIENT), INITIAL_BALANCE - BUDGET);

        vm.expectEmit(address(_core));
        emit IERC8183.JobSubmitted(id, WORKER, DELIVERABLE);
        vm.prank(WORKER);
        _core.submit(id, DELIVERABLE, "");
        _assertStatus(id, IERC8183.Status.Submitted);

        vm.expectEmit(address(_core));
        emit IERC8183.JobCompleted(id, EVALUATOR, REASON);
        vm.expectEmit(address(_core));
        emit IERC8183.PaymentReleased(id, WORKER, BUDGET);
        vm.prank(EVALUATOR);
        _core.complete(id, REASON, "");
        _assertStatus(id, IERC8183.Status.Completed);
        assertEq(_token.balanceOf(WORKER), BUDGET);
        assertEq(_token.balanceOf(address(_core)), 0);
    }

    function testOpenRejectRequiresClientAndMovesNoTokens() public {
        uint256 id = _priced(WORKER, address(0));
        vm.prank(EVALUATOR);
        vm.expectRevert(AgenticCommerce.Unauthorized.selector);
        _core.reject(id, REASON, "");

        vm.recordLogs();
        vm.prank(CLIENT);
        _core.reject(id, REASON, "");
        assertEq(vm.getRecordedLogs().length, 1);
        assertEq(_token.balanceOf(CLIENT), INITIAL_BALANCE);
        _assertStatus(id, IERC8183.Status.Rejected);
    }

    function testFundedRejectRefundsClient() public {
        _rejectEscrow(_funded(address(0)));
    }

    function testSubmittedRejectRefundsClient() public {
        _rejectEscrow(_submitted(address(0)));
    }

    function testClaimRefundCannotRunBeforeExpiryOrWithoutEscrow() public {
        uint256 open = _create(WORKER, address(0));
        uint256 funded = _funded(address(0));
        vm.expectRevert(AgenticCommerce.NotExpired.selector);
        _core.claimRefund(funded);
        vm.warp(EXPIRY);
        vm.expectRevert(AgenticCommerce.InvalidStatus.selector);
        _core.claimRefund(open);
    }

    function testAnyoneCanRefundFundedJobAtExpiryEvenWithRevertingHook() public {
        RecordingHook hook = new RecordingHook(_core);
        uint256 id = _funded(address(hook));
        hook.blockCallbacks(true, true);

        vm.prank(EVALUATOR);
        vm.expectRevert(RecordingHook.Blocked.selector);
        _core.reject(id, REASON, "");
        _claimAtExpiry(id);
    }

    function testAnyoneCanRefundSubmittedJobAtExpiryEvenWithRevertingHook() public {
        RecordingHook hook = new RecordingHook(_core);
        uint256 id = _submitted(address(hook));
        hook.blockCallbacks(true, true);

        vm.prank(EVALUATOR);
        vm.expectRevert(RecordingHook.Blocked.selector);
        _core.complete(id, REASON, "");
        _claimAtExpiry(id);
    }

    function testRejectAndRefundCannotSettleTerminalJobAgain() public {
        uint256 id = _funded(address(0));
        vm.prank(EVALUATOR);
        _core.reject(id, REASON, "");
        vm.prank(EVALUATOR);
        vm.expectRevert(AgenticCommerce.InvalidStatus.selector);
        _core.reject(id, REASON, "");
        vm.warp(EXPIRY);
        vm.expectRevert(AgenticCommerce.InvalidStatus.selector);
        _core.claimRefund(id);
    }

    function testBothHooksReceiveAllSelectorEncodingsAroundCoreEvents() public {
        RecordingHook hook = new RecordingHook(_core);
        uint256 id = _create(address(0), address(hook));
        bytes memory params = hex"deadbeef";

        _expectBefore(hook, id, IERC8183.setProvider.selector, abi.encode(WORKER, params));
        vm.expectEmit(address(_core));
        emit IERC8183.ProviderSet(id, WORKER);
        _expectAfter(hook, id, IERC8183.setProvider.selector, abi.encode(WORKER, params));
        vm.prank(CLIENT);
        _core.setProvider(id, WORKER, params);

        _expectBefore(hook, id, IERC8183.setBudget.selector, abi.encode(BUDGET, params));
        vm.expectEmit(address(_core));
        emit IERC8183.BudgetSet(id, BUDGET);
        _expectAfter(hook, id, IERC8183.setBudget.selector, abi.encode(BUDGET, params));
        vm.prank(CLIENT);
        _core.setBudget(id, BUDGET, params);

        _expectBefore(hook, id, IERC8183.fund.selector, params);
        vm.expectEmit(address(_core));
        emit IERC8183.JobFunded(id, CLIENT, BUDGET);
        _expectAfter(hook, id, IERC8183.fund.selector, params);
        vm.prank(CLIENT);
        _core.fund(id, BUDGET, params);

        _expectBefore(hook, id, IERC8183.submit.selector, abi.encode(DELIVERABLE, params));
        vm.expectEmit(address(_core));
        emit IERC8183.JobSubmitted(id, WORKER, DELIVERABLE);
        _expectAfter(hook, id, IERC8183.submit.selector, abi.encode(DELIVERABLE, params));
        vm.prank(WORKER);
        _core.submit(id, DELIVERABLE, params);

        _expectBefore(hook, id, IERC8183.complete.selector, abi.encode(REASON, params));
        vm.expectEmit(address(_core));
        emit IERC8183.PaymentReleased(id, WORKER, BUDGET);
        _expectAfter(hook, id, IERC8183.complete.selector, abi.encode(REASON, params));
        vm.prank(EVALUATOR);
        _core.complete(id, REASON, params);

        uint256 other = _funded(address(hook));
        _expectBefore(hook, other, IERC8183.reject.selector, abi.encode(REASON, params));
        vm.expectEmit(address(_core));
        emit IERC8183.Refunded(other, CLIENT, BUDGET);
        _expectAfter(hook, other, IERC8183.reject.selector, abi.encode(REASON, params));
        vm.prank(EVALUATOR);
        _core.reject(other, REASON, params);
    }

    function testHookCannotReenterFunding() public {
        RecordingHook hook = new RecordingHook(_core);
        uint256 id = _priced(WORKER, address(hook));
        hook.enableReentry();

        vm.prank(CLIENT);
        vm.expectRevert(ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector);
        _core.fund(id, BUDGET, "");
        _assertStatus(id, IERC8183.Status.Open);
        assertEq(_token.balanceOf(address(_core)), 0);
    }

    function testAfterHookRevertRollsBackEscrowAndStatus() public {
        RecordingHook hook = new RecordingHook(_core);
        uint256 id = _priced(WORKER, address(hook));
        hook.blockCallbacks(false, true);

        vm.prank(CLIENT);
        vm.expectRevert(RecordingHook.Blocked.selector);
        _core.fund(id, BUDGET, "");
        _assertStatus(id, IERC8183.Status.Open);
        assertEq(_token.balanceOf(CLIENT), INITIAL_BALANCE);
        assertEq(_token.balanceOf(address(_core)), 0);
        assertEq(_token.allowance(CLIENT, address(_core)), INITIAL_BALANCE);
    }

    function _create(address provider, address hook) private returns (uint256) {
        vm.prank(CLIENT);
        return _core.createJob(provider, EVALUATOR, EXPIRY, "Normalize dates", hook);
    }

    function _priced(address provider, address hook) private returns (uint256 id) {
        id = _create(provider, hook);
        vm.prank(CLIENT);
        _core.setBudget(id, BUDGET, "");
    }

    function _funded(address hook) private returns (uint256 id) {
        id = _priced(WORKER, hook);
        vm.prank(CLIENT);
        _core.fund(id, BUDGET, "");
    }

    function _submitted(address hook) private returns (uint256 id) {
        id = _funded(hook);
        vm.prank(WORKER);
        _core.submit(id, DELIVERABLE, "");
    }

    function _rejectEscrow(uint256 id) private {
        vm.prank(CLIENT);
        vm.expectRevert(AgenticCommerce.Unauthorized.selector);
        _core.reject(id, REASON, "");

        vm.expectEmit(address(_core));
        emit IERC8183.Refunded(id, CLIENT, BUDGET);
        vm.expectEmit(address(_core));
        emit IERC8183.JobRejected(id, EVALUATOR, REASON);
        vm.prank(EVALUATOR);
        _core.reject(id, REASON, "");
        _assertStatus(id, IERC8183.Status.Rejected);
        assertEq(_token.balanceOf(address(_core)), 0);
        assertEq(_token.balanceOf(CLIENT), INITIAL_BALANCE);
    }

    function _claimAtExpiry(uint256 id) private {
        vm.warp(EXPIRY);
        vm.expectEmit(address(_core));
        emit IERC8183.Refunded(id, CLIENT, BUDGET);
        vm.expectEmit(address(_core));
        emit IERC8183.JobExpired(id);
        vm.prank(ANYONE);
        _core.claimRefund(id);
        _assertStatus(id, IERC8183.Status.Expired);
        assertEq(_token.balanceOf(address(_core)), 0);
        assertEq(_token.balanceOf(CLIENT), INITIAL_BALANCE);
    }

    function _assertStatus(uint256 id, IERC8183.Status status) private view {
        assertEq(uint256(_core.getJob(id).status), uint256(status));
    }

    function _expectBefore(RecordingHook hook, uint256 id, bytes4 selector, bytes memory data) private {
        vm.expectEmit(address(hook));
        emit RecordingHook.Callback(true, id, selector, data);
    }

    function _expectAfter(RecordingHook hook, uint256 id, bytes4 selector, bytes memory data) private {
        vm.expectEmit(address(hook));
        emit RecordingHook.Callback(false, id, selector, data);
    }
}
