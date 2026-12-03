# Prompt 02 — shared TypeScript core and the evaluator (sent to a coding agent on 2026-12-04)

I am building a pay-on-pass marketplace for AI coding agents during a hackathon. The on-chain part is an ERC-8183 core contract plus a market hook; their interfaces are in `contracts/src/interfaces/` and the rules are in `docs/SPEC.md`. Another agent is implementing the Solidity contracts at the same time, so do not edit anything under `contracts/`. Please build the TypeScript side described below.

## Layout

A pnpm workspace at the repo root (Node 22, TypeScript, ESM, strict mode, `viem` for chain access, `vitest` for tests):

- `packages/core` — shared library.
- `packages/evaluator` — the evaluator service and its sandbox runner.
- `runner/` — the Docker image used by the sandbox.

## packages/core

- ABIs for `IERC8183`, `IPayOnPassHook` and an ERC-20, written as `as const` TypeScript arrays that match the Solidity interfaces exactly (hand-write them from the `.sol` files; add a test that compares them with `forge inspect <Interface> abi` output if `forge` is available, and skip that test otherwise).
- Artifact helpers for the four JSON documents in SPEC section 3 (`aem.task/0`, `aem.delivery/0`, `aem.hidden/0` as sent on-chain, `aem.report/0`): types, validation (with zod), canonical serialization (sorted keys, no extra whitespace, UTF-8), `keccak256` of the bytes, and the hidden-test commitment `keccak256(abi.encode(keccak256(hiddenTests), salt))`.
- Delivery validation: exactly one file, named exactly as the task's `entrypoint`; reject any other name, any `/` or `..`, and anything over `limits.max_delivery_bytes`.
- A `MarketClient` class built on viem that takes an RPC URL, chain id, the core and hook addresses, and an optional account. Methods: `listJobs()`, `getJob(id)`, `getMarket(id)`, `postTask(...)` (createJob then setBudget with encoded OpenParams), `placeBid`, `award(id)` (setProvider, setBudget, fund, with ERC-20 approve when needed), `submitDelivery`, `revealHiddenTests`, `complete`, `reject`, `claimRefund`, and `getArtifacts(id)` which reads `TaskPosted`, `DeliveryPublished`, `HiddenTestsRevealed` and `ReportPublished` logs and returns the decoded, hash-checked documents. Keys come from the caller; never read or log key material yourself.

## runner/

- `runner/Dockerfile`: `python:3.12-slim` with a pinned `pytest`, a non-root user, and `runner/run_tests.py` as the entrypoint.
- `run_tests.py` reads `/in/solution/<entrypoint>` and `/in/tests/*.py` (both mounted read-only), copies them into a fresh directory, runs pytest once per test file in a subprocess with a timeout, and prints one JSON line with per-file `passed`, `failed`, `errors`, `total`, and the test node ids that failed.

## packages/evaluator

- `evaluate(task, delivery, hidden | null, options)` → an `aem.report/0` document. Steps: validate the delivery; write the solution and the test files (visible tests from the task package; hidden tests only if revealed) into a temporary directory; record sha256 of every test file; run the container with `--network none --read-only --tmpfs /tmp --memory 256m --cpus 1 --pids-limit 128 --cap-drop ALL --security-opt no-new-privileges`, the two input directories mounted read-only, and a wall-clock timeout; parse the JSON line; recompute the test-file hashes afterwards and fail the evaluation if any changed. Also count the test functions in each test file statically (Python `ast`, run inside the same image) and fail if the runner reports a different total, so a delivery that exits early or hides tests cannot pass.
- Verdict: `complete` only if the delivery is valid, every visible test passes, and, when hidden tests were revealed, every hidden test passes. If hidden tests were not revealed and the reveal window has passed, judge on visible tests only and set `hidden.revealed = false` with a reason that says so.
- `packages/evaluator/src/service.ts`: a long-running loop that polls the chain (configurable interval), finds jobs whose evaluator is its own address and whose status is Submitted, waits until the hidden tests are revealed or the reveal window has passed, evaluates, and calls `complete` or `reject` with `reason = keccak256(report)` and the report bytes. The signing key is read from the environment variable `EVALUATOR_PRIVATE_KEY` in this host process only; it must never be passed to, mounted into, or reachable from the container.
- A CLI: `aem-evaluate --task task.json --delivery delivery.json [--hidden hidden.json]` that prints the report, for local use without a chain.

## Examples and tests

- `examples/normalize-date/`: a task package for "normalize dates written in many formats to YYYY-MM-DD" with about 8 visible tests and 6 hidden tests (hidden tests cover cases the visible ones do not, such as two-digit years and month names), a correct solution, and a "shortcut" solution that only special-cases the visible inputs.
- Vitest tests: artifact hashing and the commitment match the Solidity definitions (include a fixed test vector you compute with `cast keccak`/`cast abi-encode` if `cast` exists); delivery validation; with Docker available, the correct solution passes all tests and the shortcut solution passes visible tests but fails hidden ones; a delivery that edits a test file at import time, one that calls `os._exit(0)`, and one that sleeps past the timeout all fail.

## What to return

The changed files, the output of `pnpm -r test`, whether Docker was available for the sandbox tests, and anything in the spec you think is wrong or risky.
