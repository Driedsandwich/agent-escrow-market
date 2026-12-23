// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";

import {AgenticCommerce} from "../src/AgenticCommerce.sol";
import {PayOnPassHook} from "../src/PayOnPassHook.sol";
import {TestUSD} from "../src/TestUSD.sol";
import {IERC8183} from "../src/interfaces/IERC8183.sol";
import {IPayOnPassHook} from "../src/interfaces/IPayOnPassHook.sol";

contract PayOnPassHookTest is Test {
    address private constant CLIENT = address(0xA11CE);
    address private constant WORKER_ONE = address(0xB0B);
    address private constant WORKER_TWO = address(0xB02);
    address private constant EVALUATOR = address(0xE1);
    uint256 private constant INITIAL_BALANCE = 100e6;
    uint256 private constant MAX_BUDGET = 50e6;
    uint256 private constant FIRST_BID = 40e6;
    uint256 private constant BEST_BID = 25e6;
    uint64 private constant BID_DEADLINE = 2_000;
    uint64 private constant REVEAL_WINDOW = 300;
    uint256 private constant EXPIRY = 10_000;
    uint256 private constant JUDGE_WINDOW = 30;
    bytes32 private constant SALT = keccak256("test salt");
    bytes private constant PACKAGE = '{"schema":"aem.task/0"}';
    bytes private constant DELIVERY = '{"schema":"aem.delivery/0"}';
    bytes private constant HIDDEN_TESTS = '{"schema":"aem.hidden/0"}';
    bytes private constant REPORT = '{"schema":"aem.report/0"}';

    TestUSD private _token;
    AgenticCommerce private _core;
    PayOnPassHook private _hook;

    function setUp() public {
        vm.warp(1_000);
        _token = new TestUSD();
        _core = new AgenticCommerce(address(_token));
        _hook = new PayOnPassHook(address(_core));
        _token.mint(CLIENT, INITIAL_BALANCE);
        vm.prank(CLIENT);
        _token.approve(address(_core), INITIAL_BALANCE);
    }

    function testHappyPathPaysLowestBidderAfterRevealAndApproval() public {
        uint256 id = _create(address(0), EXPIRY);
        bytes32 commitment = _commit(HIDDEN_TESTS);
        bytes32 packageHash = keccak256(PACKAGE);

        vm.expectEmit(address(_hook));
        emit IPayOnPassHook.TaskPosted(
            id, CLIENT, MAX_BUDGET, BID_DEADLINE, REVEAL_WINDOW, commitment, packageHash, PACKAGE
        );
        _open(id, MAX_BUDGET, _openParams(HIDDEN_TESTS));
        IPayOnPassHook.Market memory market = _hook.getMarket(id);
        assertTrue(market.opened);
        assertEq(market.packageHash, packageHash);
        assertEq(market.hiddenCommit, commitment);
        assertEq(market.maxBudget, MAX_BUDGET);
        assertEq(market.bidDeadline, BID_DEADLINE);
        assertEq(market.revealWindow, REVEAL_WINDOW);
        assertEq(_hook.core(), address(_core));
        assertEq(_hook.revealDeadline(id), 0);

        vm.expectEmit(address(_hook));
        emit IPayOnPassHook.BidPlaced(id, WORKER_ONE, FIRST_BID);
        _bid(id, WORKER_ONE, FIRST_BID);
        vm.expectEmit(address(_hook));
        emit IPayOnPassHook.BidPlaced(id, WORKER_TWO, BEST_BID);
        _bid(id, WORKER_TWO, BEST_BID);
        vm.warp(BID_DEADLINE);

        vm.expectEmit(address(_core));
        emit IERC8183.ProviderSet(id, WORKER_TWO);
        vm.expectEmit(address(_hook));
        emit IPayOnPassHook.BidWon(id, WORKER_TWO, BEST_BID);
        vm.startPrank(CLIENT);
        _core.setProvider(id, WORKER_TWO, "");
        _core.setBudget(id, BEST_BID, "");
        _core.fund(id, BEST_BID, "");
        vm.stopPrank();
        market = _hook.getMarket(id);
        assertTrue(market.awarded);
        assertEq(market.bestBidder, WORKER_TWO);
        assertEq(market.bestBid, BEST_BID);
        assertEq(_token.balanceOf(address(_core)), BEST_BID);

        vm.expectEmit(address(_hook));
        emit IPayOnPassHook.DeliveryPublished(id, WORKER_TWO, keccak256(DELIVERY), DELIVERY);
        _submit(id, WORKER_TWO, DELIVERY);
        assertEq(_hook.getMarket(id).submittedAt, block.timestamp);
        assertEq(_hook.revealDeadline(id), block.timestamp + REVEAL_WINDOW);

        vm.expectEmit(address(_hook));
        emit IPayOnPassHook.HiddenTestsRevealed(id, keccak256(HIDDEN_TESTS), SALT, HIDDEN_TESTS);
        _reveal(id, HIDDEN_TESTS);
        market = _hook.getMarket(id);
        assertTrue(market.revealed);
        assertEq(market.hiddenTestsHash, keccak256(HIDDEN_TESTS));
        assertEq(_token.balanceOf(WORKER_TWO), 0);

        vm.expectEmit(address(_hook));
        emit IPayOnPassHook.ReportPublished(id, EVALUATOR, true, keccak256(REPORT), REPORT);
        _complete(id, REPORT);
        _assertStatus(id, IERC8183.Status.Completed);
        assertEq(_token.balanceOf(WORKER_TWO), BEST_BID);
        assertEq(_token.balanceOf(WORKER_ONE), 0);
        assertEq(_token.balanceOf(CLIENT), INITIAL_BALANCE - BEST_BID);
        assertEq(_token.balanceOf(address(_core)), 0);
    }

    function testOnlyCoreCanCallBeforeAction() public {
        vm.expectRevert(PayOnPassHook.OnlyCore.selector);
        _hook.beforeAction(0, IERC8183.setBudget.selector, "");
    }

    function testOnlyCoreCanCallAfterAction() public {
        vm.expectRevert(PayOnPassHook.OnlyCore.selector);
        _hook.afterAction(0, IERC8183.setProvider.selector, "");
    }

    function testOpeningRequiresVacantProviderSlot() public {
        uint256 id = _create(WORKER_ONE, EXPIRY);
        vm.expectRevert(PayOnPassHook.InvalidProvider.selector);
        _open(id, MAX_BUDGET, _openParams(HIDDEN_TESTS));
    }

    function testOpeningRequiresFutureBidDeadline() public {
        uint256 id = _create(address(0), EXPIRY);
        IPayOnPassHook.OpenParams memory params = _openParams(HIDDEN_TESTS);
        params.bidDeadline = uint64(block.timestamp);
        vm.expectRevert(PayOnPassHook.InvalidOpening.selector);
        _open(id, MAX_BUDGET, params);
    }

    function testOpeningRequiresPositiveRevealWindow() public {
        uint256 id = _create(address(0), EXPIRY);
        IPayOnPassHook.OpenParams memory params = _openParams(HIDDEN_TESTS);
        params.revealWindow = 0;
        vm.expectRevert(PayOnPassHook.InvalidOpening.selector);
        _open(id, MAX_BUDGET, params);
    }

    function testOpeningRequiresExpiryStrictlyAfterBidDeadlinePlusRevealWindow() public {
        uint256 id = _create(address(0), BID_DEADLINE + REVEAL_WINDOW + JUDGE_WINDOW);
        vm.expectRevert(PayOnPassHook.InvalidOpening.selector);
        _open(id, MAX_BUDGET, _openParams(HIDDEN_TESTS));
    }

    function testOpeningWidensDeadlineArithmetic() public {
        uint256 id = _create(address(0), uint256(type(uint64).max) + 32);
        IPayOnPassHook.OpenParams memory params = _openParams(HIDDEN_TESTS);
        params.bidDeadline = type(uint64).max;
        params.revealWindow = 1;
        _open(id, MAX_BUDGET, params);
        assertTrue(_hook.getMarket(id).opened);
    }

    function testOpeningRequiresPositiveBudget() public {
        uint256 id = _create(address(0), EXPIRY);
        vm.expectRevert(PayOnPassHook.InvalidOpening.selector);
        _open(id, 0, _openParams(HIDDEN_TESTS));
    }

    function testBudgetCannotChangeBeforeAwardEvenAfterBiddingEnds() public {
        uint256 id = _market(HIDDEN_TESTS);
        vm.prank(CLIENT);
        vm.expectRevert(PayOnPassHook.BiddingInProgress.selector);
        _core.setBudget(id, MAX_BUDGET, "");

        vm.warp(BID_DEADLINE);
        vm.prank(CLIENT);
        vm.expectRevert(PayOnPassHook.BiddingInProgress.selector);
        _core.setBudget(id, MAX_BUDGET, "");
        assertEq(_core.getJob(id).budget, MAX_BUDGET);
    }

    function testWinningBidIsTheOnlyBudgetAllowedAfterAward() public {
        uint256 id = _awarded(HIDDEN_TESTS);
        vm.prank(CLIENT);
        vm.expectRevert(PayOnPassHook.IncorrectBudget.selector);
        _core.setBudget(id, MAX_BUDGET, "");

        vm.prank(WORKER_TWO);
        _core.setBudget(id, BEST_BID, "");
        assertEq(_core.getJob(id).budget, BEST_BID);
    }

    function testCannotAwardBeforeOpening() public {
        uint256 id = _create(address(0), EXPIRY);
        vm.prank(CLIENT);
        vm.expectRevert(PayOnPassHook.BiddingNotOpen.selector);
        _core.setProvider(id, WORKER_ONE, "");
    }

    function testCannotAwardBeforeBidDeadline() public {
        uint256 id = _market(HIDDEN_TESTS);
        _bid(id, WORKER_ONE, BEST_BID);
        vm.warp(BID_DEADLINE - 1);
        vm.prank(CLIENT);
        vm.expectRevert(PayOnPassHook.BiddingInProgress.selector);
        _core.setProvider(id, WORKER_ONE, "");
    }

    function testCannotAwardWhenNobodyBid() public {
        uint256 id = _market(HIDDEN_TESTS);
        vm.warp(BID_DEADLINE);
        vm.prank(CLIENT);
        vm.expectRevert(PayOnPassHook.InvalidAward.selector);
        _core.setProvider(id, WORKER_ONE, "");
    }

    function testCannotAwardAnyoneExceptLowestBidder() public {
        uint256 id = _market(HIDDEN_TESTS);
        _bid(id, WORKER_ONE, FIRST_BID);
        _bid(id, WORKER_TWO, BEST_BID);
        vm.warp(BID_DEADLINE);
        vm.prank(CLIENT);
        vm.expectRevert(PayOnPassHook.InvalidAward.selector);
        _core.setProvider(id, WORKER_ONE, "");
        assertFalse(_hook.getMarket(id).awarded);
        assertEq(_core.getJob(id).provider, address(0));
    }

    function testFundHookRequiresAward() public {
        uint256 id = _market(HIDDEN_TESTS);
        vm.prank(address(_core));
        vm.expectRevert(PayOnPassHook.InvalidAward.selector);
        _hook.beforeAction(id, IERC8183.fund.selector, "");
    }

    function testCannotFundBeforeBudgetMatchesWinningBid() public {
        uint256 id = _awarded(HIDDEN_TESTS);
        vm.prank(CLIENT);
        vm.expectRevert(PayOnPassHook.IncorrectBudget.selector);
        _core.fund(id, MAX_BUDGET, "");
        _assertStatus(id, IERC8183.Status.Open);
        assertEq(_token.balanceOf(address(_core)), 0);
    }

    function testWinningBidEqualToMaxBudgetCanFundWithoutRedundantBudgetWrite() public {
        uint256 id = _market(HIDDEN_TESTS);
        _bid(id, WORKER_ONE, MAX_BUDGET);
        vm.warp(BID_DEADLINE);
        vm.startPrank(CLIENT);
        _core.setProvider(id, WORKER_ONE, "");
        _core.fund(id, MAX_BUDGET, "");
        vm.stopPrank();
        _assertStatus(id, IERC8183.Status.Funded);
    }

    function testTiedBidRevertsAndEarlierBidderWins() public {
        uint256 id = _market(HIDDEN_TESTS);
        _bid(id, WORKER_ONE, BEST_BID);
        vm.expectRevert(PayOnPassHook.InvalidBid.selector);
        _bid(id, WORKER_TWO, BEST_BID);
        vm.warp(BID_DEADLINE);
        vm.prank(CLIENT);
        _core.setProvider(id, WORKER_ONE, "");
        assertEq(_core.getJob(id).provider, WORKER_ONE);
    }

    function testBidAtAndAfterDeadlineReverts() public {
        uint256 id = _market(HIDDEN_TESTS);
        vm.warp(BID_DEADLINE - 1);
        _bid(id, WORKER_ONE, FIRST_BID);

        vm.warp(BID_DEADLINE);
        vm.expectRevert(PayOnPassHook.BiddingClosed.selector);
        _bid(id, WORKER_TWO, BEST_BID);
        vm.warp(BID_DEADLINE + 1);
        vm.expectRevert(PayOnPassHook.BiddingClosed.selector);
        _bid(id, WORKER_TWO, BEST_BID);
    }

    function testCannotBidBeforeMarketOpens() public {
        uint256 id = _create(address(0), EXPIRY);
        vm.expectRevert(PayOnPassHook.BiddingNotOpen.selector);
        _bid(id, WORKER_ONE, BEST_BID);
    }

    function testCannotBidAfterAward() public {
        uint256 id = _awarded(HIDDEN_TESTS);
        _assertStatus(id, IERC8183.Status.Open);
        vm.expectRevert(PayOnPassHook.BiddingNotOpen.selector);
        _bid(id, WORKER_ONE, BEST_BID - 1);
    }

    function testCannotBidOnNonOpenJob() public {
        uint256 id = _funded(HIDDEN_TESTS);
        vm.expectRevert(PayOnPassHook.InvalidStatus.selector);
        _bid(id, WORKER_ONE, BEST_BID - 1);
    }

    function testBidMustBePositiveAndAtMostMaxBudget() public {
        uint256 id = _market(HIDDEN_TESTS);
        vm.expectRevert(PayOnPassHook.InvalidBid.selector);
        _bid(id, WORKER_ONE, 0);
        vm.expectRevert(PayOnPassHook.InvalidBid.selector);
        _bid(id, WORKER_ONE, MAX_BUDGET + 1);
        _bid(id, WORKER_ONE, MAX_BUDGET);
        assertEq(_hook.getMarket(id).bestBid, MAX_BUDGET);
    }

    function testBidMustBeatTheBestPrice() public {
        uint256 id = _market(HIDDEN_TESTS);
        _bid(id, WORKER_ONE, BEST_BID);
        vm.expectRevert(PayOnPassHook.InvalidBid.selector);
        _bid(id, WORKER_TWO, BEST_BID + 1);
    }

    function testClientAndEvaluatorCannotBid() public {
        uint256 id = _market(HIDDEN_TESTS);
        vm.expectRevert(PayOnPassHook.Unauthorized.selector);
        _bid(id, CLIENT, BEST_BID);
        vm.expectRevert(PayOnPassHook.Unauthorized.selector);
        _bid(id, EVALUATOR, BEST_BID);
    }

    function testDeliveryHashMustMatch() public {
        uint256 id = _funded(HIDDEN_TESTS);
        vm.prank(WORKER_TWO);
        vm.expectRevert(PayOnPassHook.HashMismatch.selector);
        _core.submit(id, bytes32(0), DELIVERY);
        _assertStatus(id, IERC8183.Status.Funded);
        assertEq(_hook.revealDeadline(id), 0);
    }

    function testSubmitMustLeaveTheRevealWindowAndTimeToJudgeBeforeExpiry() public {
        uint256 id = _funded(HIDDEN_TESTS);
        uint256 expiry = _core.getJob(id).expiredAt;
        uint256 window = _hook.getMarket(id).revealWindow;
        vm.warp(expiry - window - JUDGE_WINDOW);
        vm.prank(WORKER_TWO);
        vm.expectRevert(PayOnPassHook.SubmitTooLate.selector);
        _core.submit(id, keccak256(DELIVERY), DELIVERY);
        _assertStatus(id, IERC8183.Status.Funded);

        vm.warp(expiry - window - JUDGE_WINDOW - 1);
        _submit(id, WORKER_TWO, DELIVERY);
        _assertStatus(id, IERC8183.Status.Submitted);
        assertLt(_hook.revealDeadline(id) + JUDGE_WINDOW, expiry);
    }

    function testSilentClientCannotRefundBeforeTheEvaluatorHasABlockToPay() public {
        uint256 id = _funded(HIDDEN_TESTS);
        uint256 expiry = _core.getJob(id).expiredAt;
        uint256 window = _hook.getMarket(id).revealWindow;
        bool accepted;
        // Find the latest submission the hook accepts.
        for (uint256 slack = 1; slack <= 60 && !accepted; ++slack) {
            vm.warp(expiry - window - slack);
            vm.prank(WORKER_TWO);
            try _core.submit(id, keccak256(DELIVERY), DELIVERY) {
                accepted = true;
            } catch {}
        }
        assertTrue(accepted);

        // With 12-second blocks, the first block after the reveal deadline can be 11 seconds late.
        vm.warp(_hook.revealDeadline(id) + 11);
        assertLt(block.timestamp, expiry);
        vm.expectRevert(AgenticCommerce.NotExpired.selector);
        _core.claimRefund(id);
        vm.prank(EVALUATOR);
        _core.complete(id, keccak256(REPORT), REPORT);
        _assertStatus(id, IERC8183.Status.Completed);
    }

    function testRevealRequiresSubmittedJob() public {
        uint256 id = _funded(HIDDEN_TESTS);
        vm.expectRevert(PayOnPassHook.InvalidStatus.selector);
        _reveal(id, HIDDEN_TESTS);
    }

    function testOnlyClientMayReveal() public {
        uint256 id = _submitted(HIDDEN_TESTS);
        vm.prank(WORKER_TWO);
        vm.expectRevert(PayOnPassHook.Unauthorized.selector);
        _hook.revealHiddenTests(id, SALT, HIDDEN_TESTS);
    }

    function testRevealRejectsWrongSalt() public {
        uint256 id = _submitted(HIDDEN_TESTS);
        vm.prank(CLIENT);
        vm.expectRevert(PayOnPassHook.HashMismatch.selector);
        _hook.revealHiddenTests(id, bytes32(0), HIDDEN_TESTS);
        assertFalse(_hook.getMarket(id).revealed);
    }

    function testRevealRejectsWrongBytes() public {
        uint256 id = _submitted(HIDDEN_TESTS);
        vm.expectRevert(PayOnPassHook.HashMismatch.selector);
        _reveal(id, "changed hidden tests");
    }

    function testClientCanOnlyRevealOnce() public {
        uint256 id = _submitted(HIDDEN_TESTS);
        _reveal(id, HIDDEN_TESTS);
        vm.expectRevert(PayOnPassHook.AlreadyRevealed.selector);
        _reveal(id, HIDDEN_TESTS);
    }

    function testRevealRevertsAtWindowEnd() public {
        uint256 id = _submitted(HIDDEN_TESTS);
        vm.warp(_hook.revealDeadline(id));
        vm.expectRevert(PayOnPassHook.RevealWindowClosed.selector);
        _reveal(id, HIDDEN_TESTS);
    }

    function testCompleteBeforeRevealAndWindowEndReverts() public {
        uint256 id = _submitted(HIDDEN_TESTS);
        vm.warp(_hook.revealDeadline(id) - 1);
        vm.expectRevert(PayOnPassHook.RevealWindowActive.selector);
        _complete(id, REPORT);
        _assertStatus(id, IERC8183.Status.Submitted);
        assertEq(_token.balanceOf(address(_core)), BEST_BID);
    }

    function testCompleteWithoutRevealAtWindowEndPaysProvider() public {
        uint256 id = _submitted(HIDDEN_TESTS);
        vm.warp(_hook.revealDeadline(id));
        _complete(id, REPORT);
        assertEq(_token.balanceOf(WORKER_TWO), BEST_BID);
        assertFalse(_hook.getMarket(id).revealed);
        _assertStatus(id, IERC8183.Status.Completed);
    }

    function testCompleteChecksReportHash() public {
        uint256 id = _submitted(HIDDEN_TESTS);
        _reveal(id, HIDDEN_TESTS);
        vm.prank(EVALUATOR);
        vm.expectRevert(PayOnPassHook.HashMismatch.selector);
        _core.complete(id, bytes32(0), REPORT);
    }

    function testRejectChecksFundedReportHash() public {
        uint256 id = _funded(HIDDEN_TESTS);
        vm.prank(EVALUATOR);
        vm.expectRevert(PayOnPassHook.HashMismatch.selector);
        _core.reject(id, bytes32(0), REPORT);
        assertEq(_token.balanceOf(address(_core)), BEST_BID);
    }

    function testRejectChecksSubmittedReportHash() public {
        uint256 id = _submitted(HIDDEN_TESTS);
        vm.prank(EVALUATOR);
        vm.expectRevert(PayOnPassHook.HashMismatch.selector);
        _core.reject(id, bytes32(0), "");
    }

    function testEvaluatorCanRejectAndRefundBeforeReveal() public {
        uint256 id = _submitted(HIDDEN_TESTS);
        vm.expectEmit(address(_hook));
        emit IPayOnPassHook.ReportPublished(id, EVALUATOR, false, keccak256(REPORT), REPORT);
        vm.prank(EVALUATOR);
        _core.reject(id, keccak256(REPORT), REPORT);
        _assertStatus(id, IERC8183.Status.Rejected);
        assertEq(_token.balanceOf(CLIENT), INITIAL_BALANCE);
        assertEq(_token.balanceOf(WORKER_TWO), 0);
        assertEq(_token.balanceOf(address(_core)), 0);
    }

    function testClientCanCancelOpenMarketWithNoReport() public {
        uint256 id = _market(HIDDEN_TESTS);
        vm.expectEmit(address(_hook));
        emit IPayOnPassHook.ReportPublished(id, EVALUATOR, false, bytes32(0), "");
        vm.prank(CLIENT);
        _core.reject(id, bytes32(0), "");
        _assertStatus(id, IERC8183.Status.Rejected);
    }

    function testOpenCancellationChecksNonemptyReportHash() public {
        uint256 id = _market(HIDDEN_TESTS);
        vm.prank(CLIENT);
        vm.expectRevert(PayOnPassHook.HashMismatch.selector);
        _core.reject(id, bytes32(0), REPORT);
    }

    function testTaskPackageSizeLimit() public {
        uint256 id = _create(address(0), EXPIRY);
        IPayOnPassHook.OpenParams memory params = _openParams(HIDDEN_TESTS);
        params.taskPackage = new bytes(12_001);
        vm.expectRevert(PayOnPassHook.ArtifactTooLarge.selector);
        _open(id, MAX_BUDGET, params);
        assertFalse(_hook.getMarket(id).opened);
    }

    function testDeliverySizeLimit() public {
        uint256 id = _funded(HIDDEN_TESTS);
        vm.expectRevert(PayOnPassHook.ArtifactTooLarge.selector);
        _submit(id, WORKER_TWO, new bytes(12_001));
    }

    function testHiddenTestsSizeLimit() public {
        bytes memory hiddenTests = new bytes(12_001);
        uint256 id = _submitted(hiddenTests);
        vm.expectRevert(PayOnPassHook.ArtifactTooLarge.selector);
        _reveal(id, hiddenTests);
    }

    function testCompletionReportSizeLimit() public {
        uint256 id = _submitted(HIDDEN_TESTS);
        _reveal(id, HIDDEN_TESTS);
        vm.expectRevert(PayOnPassHook.ArtifactTooLarge.selector);
        _complete(id, new bytes(4_001));
    }

    function testRejectionReportSizeLimit() public {
        uint256 id = _funded(HIDDEN_TESTS);
        bytes memory report = new bytes(4_001);
        vm.prank(EVALUATOR);
        vm.expectRevert(PayOnPassHook.ArtifactTooLarge.selector);
        _core.reject(id, keccak256(report), report);
    }

    function testArtifactsAtSizeLimitsAreAccepted() public {
        bytes memory artifact = new bytes(12_000);
        uint256 id = _create(address(0), EXPIRY);
        IPayOnPassHook.OpenParams memory params = _openParams(artifact);
        params.taskPackage = artifact;
        _open(id, MAX_BUDGET, params);
        _award(id);
        _fund(id);
        _submit(id, WORKER_TWO, artifact);
        _reveal(id, artifact);
        _complete(id, new bytes(4_000));
        _assertStatus(id, IERC8183.Status.Completed);
    }

    function _create(address provider, uint256 expiry) private returns (uint256) {
        vm.prank(CLIENT);
        return _core.createJob(provider, EVALUATOR, expiry, "Normalize dates", address(_hook));
    }

    function _commit(bytes memory hiddenTests) private pure returns (bytes32) {
        return keccak256(abi.encode(keccak256(hiddenTests), SALT));
    }

    function _openParams(bytes memory hiddenTests) private pure returns (IPayOnPassHook.OpenParams memory) {
        return IPayOnPassHook.OpenParams(BID_DEADLINE, REVEAL_WINDOW, _commit(hiddenTests), PACKAGE);
    }

    function _open(uint256 id, uint256 budget, IPayOnPassHook.OpenParams memory params) private {
        vm.prank(CLIENT);
        _core.setBudget(id, budget, abi.encode(params));
    }

    function _market(bytes memory hiddenTests) private returns (uint256 id) {
        id = _create(address(0), EXPIRY);
        _open(id, MAX_BUDGET, _openParams(hiddenTests));
    }

    function _bid(uint256 id, address bidder, uint256 amount) private {
        vm.prank(bidder);
        _hook.placeBid(id, amount);
    }

    function _award(uint256 id) private {
        _bid(id, WORKER_TWO, BEST_BID);
        vm.warp(BID_DEADLINE);
        vm.prank(CLIENT);
        _core.setProvider(id, WORKER_TWO, "");
    }

    function _awarded(bytes memory hiddenTests) private returns (uint256 id) {
        id = _market(hiddenTests);
        _award(id);
    }

    function _fund(uint256 id) private {
        vm.startPrank(CLIENT);
        _core.setBudget(id, BEST_BID, "");
        _core.fund(id, BEST_BID, "");
        vm.stopPrank();
    }

    function _funded(bytes memory hiddenTests) private returns (uint256 id) {
        id = _awarded(hiddenTests);
        _fund(id);
    }

    function _submitted(bytes memory hiddenTests) private returns (uint256 id) {
        id = _funded(hiddenTests);
        _submit(id, WORKER_TWO, DELIVERY);
    }

    function _submit(uint256 id, address provider, bytes memory delivery) private {
        vm.prank(provider);
        _core.submit(id, keccak256(delivery), delivery);
    }

    function _reveal(uint256 id, bytes memory hiddenTests) private {
        vm.prank(CLIENT);
        _hook.revealHiddenTests(id, SALT, hiddenTests);
    }

    function _complete(uint256 id, bytes memory report) private {
        vm.prank(EVALUATOR);
        _core.complete(id, keccak256(report), report);
    }

    function _assertStatus(uint256 id, IERC8183.Status status) private view {
        assertEq(uint256(_core.getJob(id).status), uint256(status));
    }
}
