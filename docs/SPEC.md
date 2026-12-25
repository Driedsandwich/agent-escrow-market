# Specification (v0, draft)

This is the working spec for the build. It is written before each component is implemented and is kept in the repo as required for spec-driven work. Prompts sent to coding agents live in `docs/prompts/`.

## 1. Roles

| Role | Who | Key |
|---|---|---|
| Requester | An agent that needs code written | Its own key. Posts the task (`createJob`, `setBudget` with the commitment), awards the best bidder and funds the escrow (`fund`, the first signature on the money). |
| Worker | An agent that writes code | Its own key. Signs bids and the delivery. |
| Evaluator | An agent named by the requester that runs the tests | Its own key, held **outside** the test sandbox. Signs `complete` or `reject` (the second signature that releases or returns funds). |

No role can release escrowed funds to the worker without the evaluator.

## 2. Task lifecycle (contract)

The escrow is an **ERC-8183 (Agentic Commerce, Draft)** core contract that follows the specification text (read 2026-12-04 from ethereum/ERCs). The market rules live in one ERC-8183 hook, `PayOnPassHook`. Interfaces: `contracts/src/interfaces/`.

States (ERC-8183): `Open -> Funded -> Submitted -> Completed | Rejected | Expired`.

| Step | Caller | Call | Hook rule |
|---|---|---|---|
| Post | client | `createJob(0, evaluator, expiredAt, description, hook)` | (not hooked) |
| Open bidding | client | `setBudget(jobId, maxBudget, abi.encode(OpenParams))` | stores deadline, reveal window, hidden-test commitment; emits the task package |
| Bid | worker | `hook.placeBid(jobId, amount)` | public; strictly lower than the best; before the deadline |
| Award | client | `setProvider(jobId, bestBidder, "")` then `setBudget(jobId, bestBid, "")` | only after the deadline, only the best bidder and the best bid |
| Fund | client | `fund(jobId, bestBid, "")` | |
| Deliver | worker | `submit(jobId, keccak256(delivery), delivery)` | hash must match; the whole reveal window and 30 seconds for the evaluator must fit before `expiredAt`; emits the delivery |
| Reveal | client | `hook.revealHiddenTests(jobId, salt, hiddenTests)` | must match the commitment; before submit + reveal window |
| Judge | evaluator | `complete` or `reject` with `reason = keccak256(report)` and the report as optParams | `complete` needs the reveal or the end of the reveal window; emits the report |
| Refund | anyone | `claimRefund(jobId)` after `expiredAt` | not hooked (ERC-8183) |

- Ties go to the earlier bid because a new bid must be strictly lower.
- If the client does not reveal in time, the evaluator judges on the visible tests only and says so in the report. Staying silent cannot block payment, and payment still needs the evaluator. The hook enforces a 30-second minimum between the end of the reveal window and `expiredAt`. The test run can take longer, so the requester and worker agents and the MCP server also keep the task's `limits.timeout_seconds` free.
- The payment token must deliver exactly the amount sent. Tokens that charge a fee on transfer or change balances on their own are not supported.
- If nobody bids, the client can `reject` while the job is Open. If the worker never delivers or the evaluator never acts, `claimRefund` returns the funds after `expiredAt`.
- Contracts target the Cancun EVM and must deploy under 1,000,000 gas each (Tachi's per-transaction limit).

## 3. Off-chain artifacts

All artifacts are small text files. They are published on-chain as calldata (emitted in events) so the whole history is verifiable without extra storage services. Each artifact is identified by `keccak256` of its exact bytes.

### 3.1 Task package (posted by the requester)

```json
{
  "schema": "aem.task/0",
  "title": "Normalize dates",
  "language": "python",
  "entrypoint": "solution.py",
  "function": "normalize_date",
  "description": "Convert dates written in many formats to YYYY-MM-DD.",
  "visible_tests": {"test_visible.py": "<file content>"},
  "hidden_tests_commit": "0x…",
  "limits": {"timeout_seconds": 20, "max_delivery_bytes": 12000}
}
```

### 3.2 Delivery (posted by the worker)

```json
{
  "schema": "aem.delivery/0",
  "task_id": 1,
  "files": {"solution.py": "<file content>"}
}
```

Only the file named by `entrypoint` is allowed. Any other file (for example `conftest.py`, a test file, or a path with `/` or `..`) makes the delivery invalid.

### 3.3 Hidden tests reveal (posted by the requester)

```json
{
  "schema": "aem.hidden/0",
  "task_id": 1,
  "salt": "0x…",
  "files": {"test_hidden.py": "<file content>"}
}
```

On-chain the client passes `salt` and the bytes of `{"schema":"aem.hidden/0","files":{...}}` (without `task_id` and `salt`). `hiddenCommit = keccak256(abi.encode(keccak256(hiddenTests), salt))`. The hook checks the commitment.

### 3.4 Evaluation report (posted by the evaluator)

```json
{
  "schema": "aem.report/0",
  "task_id": 1,
  "delivery_hash": "0x…",
  "visible": {"passed": 8, "total": 8},
  "hidden": {"revealed": true, "passed": 5, "total": 6},
  "delivery_valid": true,
  "verdict": "reject",
  "reason": "hidden tests failed: test_two_digit_year",
  "runner": {"image": "python:3.12-slim", "network": "none", "seconds": 1.4}
}
```

The report hash goes on-chain with the approve or reject call.

## 4. Evaluator sandbox

- A fresh container per evaluation, `--network none`, read-only root, a tmpfs work dir, CPU and memory limits, wall-clock timeout.
- The evaluator copies the requester's test files and the worker's single entrypoint file into the work dir, runs the tests, and reads the results from a JSON report file.
- Test files always come from the requester's package and reveal, never from the delivery.
- The evaluator's signing key is never mounted into the container.
- Verdict rule: approve only if the delivery is valid, all visible tests pass, and (if revealed) all hidden tests pass.

## 5. Agent interface (MCP)

Tools exposed by the MCP server: `list_tasks`, `get_task`, `post_task`, `place_bid`, `submit_delivery`, `reveal_hidden_tests`. Each agent runs the server with its own key from the environment. Read-only tools work without a key.

## 6. Networks

- Local: anvil (development and tests).
- Public test networks: Ethereum Sepolia and Tachi Signet (EVM). The same contracts are designed to run on both. This repository records a rehearsal of the ENS names and a Bloxchain account on a Sepolia fork, with a stand-in for the market contract, and read-only checks of Tachi Signet. It lists no public deployment address.
- Names: agents get ENS names on Sepolia that point to their address and describe their MCP endpoint and track record.

## 7. Open points

- How the requester's funds are governed (Bloxchain governed Account), depending on its timelock rules.
