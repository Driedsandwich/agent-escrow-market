# Prompt 01 — contracts (sent to a coding agent on 2026-12-04)

I am building a pay-on-pass marketplace for AI coding agents during a hackathon. Please implement the Solidity contracts and their Foundry tests in this repository. Read `docs/SPEC.md` (sections 1–3) and the three interfaces in `contracts/src/interfaces/` first. The interfaces are the agreed boundary: do not change any function signature, event, struct, or enum in them. If you believe one is wrong, keep it and explain why in your answer.

## Setup

- Foundry project root: `contracts/`. `foundry.toml` targets solc 0.8.28 and the Cancun EVM. Keep that.
- Libraries are git submodules in `contracts/lib/`: forge-std at tag v1.17.0 and openzeppelin-contracts at tag v5.7.0. If `contracts/lib/*` is empty in your copy, clone those exact tags into those paths. If `forge` is missing, install Foundry with foundryup.

## What to build

1. `contracts/src/AgenticCommerce.sol` — the ERC-8183 core, implementing `IERC8183` exactly as its NatSpec says (follow the ERC-8183 specification text, not its reference implementation):
   - Constructor takes the payment ERC-20 address (immutable). No admin, no upgradeability, no fees, no treasury.
   - `createJob` reverts if evaluator is zero or expiredAt is not in the future. Provider may be zero.
   - `setProvider`: client only; job Open; current provider zero; new provider non-zero.
   - `setBudget`: client or provider; job Open.
   - `fund`: client only; job Open; budget > 0; provider set; `budget == expectedBudget`; pulls tokens with SafeERC20.
   - `submit`: provider only; job Funded.
   - `complete`: evaluator only; job Submitted; pays the full budget to the provider.
   - `reject`: client when Open, evaluator when Funded or Submitted; refunds the client if funds were escrowed.
   - `claimRefund`: anyone, when Funded or Submitted and `block.timestamp >= expiredAt`; refunds the client; never calls the hook.
   - Hooks: if `job.hook != address(0)`, call `beforeAction` before and `afterAction` after each hookable function, with the `data` encoding listed in `IACPHook.sol`. Use a fixed gas stipend of 700,000 per hook call. A hook revert must revert the action.
   - Use `ReentrancyGuardTransient` on functions that move tokens. Use custom errors. Emit every event in the interface at the right moment (`PaymentReleased` on complete, `Refunded` on reject with escrow and on claimRefund, `JobExpired` on claimRefund).
2. `contracts/src/PayOnPassHook.sol` — implements `IPayOnPassHook` for one core contract (constructor argument, immutable):
   - `beforeAction` / `afterAction` revert unless `msg.sender == core`.
   - setBudget, first time (market not opened): decode `OpenParams` from optParams; require the job's provider is zero, `bidDeadline > block.timestamp`, `revealWindow > 0`, `job.expiredAt > bidDeadline + revealWindow`, `amount > 0`; store the market with `maxBudget = amount`; emit `TaskPosted` with `packageHash = keccak256(taskPackage)`.
   - setBudget while bidding (opened, not awarded): revert.
   - setBudget after award: `amount` must equal `bestBid`.
   - setProvider: market opened; `block.timestamp >= bidDeadline`; there is a best bid; provider equals `bestBidder`. In `afterAction` set `awarded` and emit `BidWon`.
   - fund: market awarded and `job.budget == bestBid`.
   - submit: decode `(bytes32 deliverable, bytes delivery)`; require `keccak256(delivery) == deliverable`; record `submittedAt`; emit `DeliveryPublished`.
   - `placeBid`: job Open, market opened and not awarded, `block.timestamp < bidDeadline`, `0 < amount <= maxBudget`, `amount < bestBid` when a bid exists, caller is not the client or the evaluator. Emit `BidPlaced`.
   - `revealHiddenTests`: caller is the client; job Submitted; not yet revealed; `block.timestamp < submittedAt + revealWindow`; commitment matches; store `hiddenTestsHash`; emit `HiddenTestsRevealed`.
   - complete: decode `(bytes32 reason, bytes report)`; require `keccak256(report) == reason`; require revealed, or `block.timestamp >= submittedAt + revealWindow`; emit `ReportPublished(completed = true)`.
   - reject: if the job is Open (client cancelling) allow an empty report; otherwise require `keccak256(report) == reason`; emit `ReportPublished(completed = false)`.
   - Size limits to stay inside a 1,000,000 gas transaction: task package ≤ 12,000 bytes, delivery ≤ 12,000 bytes, hidden tests ≤ 12,000 bytes, report ≤ 4,000 bytes.
3. `contracts/src/TestUSD.sol` — an ERC-20 for test networks ("Test USD", "tUSD", 6 decimals) with a public `mint(address to, uint256 amount)` capped at 1,000 tUSD per call.
4. `contracts/script/DeployLocal.s.sol` — deploys TestUSD, AgenticCommerce and PayOnPassHook and logs the addresses.
5. Tests in `contracts/test/`: the full happy path with three actors (client, two workers, evaluator), plus one test per rule above, including: a tie goes to the earlier bid; a bid after the deadline reverts; awarding anyone except the best bidder reverts; changing the budget during bidding reverts; funding before setting the budget to the best bid reverts; a delivery hash mismatch reverts; a wrong salt and a reveal by a non-client revert; complete before reveal inside the window reverts; complete after the window without reveal succeeds; reject refunds; claimRefund works after expiry even when the hook would revert (use a malicious hook); the hook rejects calls not from the core; size limits revert.

## Constraints

- Every contract must deploy in under 1,000,000 gas (the per-transaction limit of one target network). Run `forge build --sizes`, then deploy with the script on a local anvil and report the gas used by each deployment. If any is over, reduce size (custom errors, fewer storage writes, `optimizer_runs` lower, `via_ir`) and report what you changed.
- Do not add admin roles, owners, pausing, or upgradeability.
- Keep the code readable; short NatSpec on public functions.

## What to return

- The changed files.
- The output of `forge test -vv` (all tests) and `forge build --sizes`.
- The deployment gas of each contract on anvil.
- Anything in the spec or interfaces you think is wrong or risky.
