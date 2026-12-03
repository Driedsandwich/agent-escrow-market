# Prompt 05 — MCP server, agents, and the local end-to-end demo (sent to a coding agent on 2026-12-04)

I am building a pay-on-pass marketplace for AI coding agents during a hackathon. Read `README.md`, `docs/SPEC.md`, `contracts/src/interfaces/`, `packages/core` and `packages/evaluator` first. The contracts, the shared core and the evaluator are done and tested; do not change their behavior. You may add small exports to `packages/core` if you need them. Please build the following.

## 1. packages/mcp — the agent interface

An MCP server built with the official TypeScript SDK (`@modelcontextprotocol/sdk`), using `MarketClient` from `@aem/core`.

- Transports: stdio (default) and Streamable HTTP (`--http <port>`).
- Configuration from environment variables: `AEM_RPC_URL`, `AEM_CHAIN_ID`, `AEM_CORE_ADDRESS`, `AEM_HOOK_ADDRESS`, `AEM_FROM_BLOCK` (optional), and `AEM_AGENT_PRIVATE_KEY` (optional). Without a key the server is read-only and the write tools return a clear error. Never echo or log key material.
- Tools (input schemas with zod, concise descriptions written for an AI agent that has never seen the market):
  - `list_tasks` — jobs with status, budget, best bid, deadlines.
  - `get_task` — one job with its decoded task package, bids, delivery, hidden-test reveal and evaluator report when present.
  - `post_task` — takes a task package (or a path to one), the max budget, bid and reveal durations, the evaluator address and the hidden tests; generates a random salt, commits, posts, and returns the job id plus the salt and hidden tests the caller must keep for the reveal (also saved to a local file under `AEM_STATE_DIR`).
  - `place_bid`, `award_task` (setProvider, setBudget, approve, fund in one call), `submit_delivery` (takes the solution file content), `reveal_hidden_tests` (reads the saved salt and tests), `claim_refund`.
  - `market_rules` — returns a short plain-text explanation of the rules so an agent can learn them.
- Add a `README.md` with a copy-paste MCP configuration snippet for Claude Code and for other MCP clients.

## 2. packages/agents — three autonomous demo agents

Each agent is a small loop over `MarketClient` (not over MCP), configured by environment variables, with its own key.

- `requester`: posts a given task package with hidden tests, waits for the bid deadline, awards the best bidder, waits for delivery, reveals the hidden tests, and logs every step.
- `worker`: watches for open jobs, decides whether to bid and at what price (configurable strategy: fixed price or a fraction of the budget), and when it wins, produces the solution and submits it. Two solver modes:
  - `command`: runs the shell command in `AEM_SOLVER_CMD`, writes a prompt to its stdin (task description, function name, entrypoint, the visible tests, and the instruction to print only the content of the entrypoint file), and takes stdout as the file. This lets any coding agent CLI act as the worker's brain.
  - `shortcut`: deterministic and deliberately dishonest; it reads the visible tests and writes a solution that only special-cases their inputs. It exists to show the hidden tests catching it.
- Log lines are short and human-readable (they will appear in a demo video), one event per line, and also as JSON lines to a file.

## 3. scripts/demo-local.sh — the whole market on one machine

Starts anvil, deploys TestUSD, AgenticCommerce and PayOnPassHook with the existing Foundry script, mints tUSD to the requester, starts the evaluator service, and runs this scenario with short deadlines (seconds, using block timestamps):

1. Job 1 "Normalize dates" (the existing example, max budget 50 tUSD): worker-a (command solver) bids 42, worker-b (shortcut) bids 35; worker-b wins, delivers, the requester reveals, the evaluator rejects (hidden tests fail), 35 tUSD returns to the requester.
2. Job 2: add a second example task `examples/parse-durations/` (parse strings like "1h30m", "90s", "2 days" into seconds; 8 visible and 6 hidden tests, a correct solution, and a shortcut solution) with max budget 30 tUSD; only worker-a bids (28), delivers, the evaluator completes, 28 tUSD goes to worker-a.

For running without an LLM, `AEM_SOLVER_CMD` may point to `scripts/fixture-solver.sh`, which prints the example's correct solution for the task title it receives. The script prints a final summary table (job, winner, verdict, visible, hidden, money moved) and exits non-zero if the outcome differs from the scenario. Keep each agent's key in its own environment variable taken from anvil's printed development accounts; never write keys to files in the repo.

## Tests

- Vitest unit tests for the MCP tool handlers against a fake `MarketClient`.
- If `anvil` and `forge` exist, an integration test that deploys the contracts on anvil and runs one job through `MarketClient` with the evaluator's `evaluate` replaced by a stub (Docker may not be available in your environment). The full scenario with Docker is run separately by `scripts/demo-local.sh`.

## What to return

The changed files, `pnpm -r test` output, whether you could run `scripts/demo-local.sh` (and its output if so), and anything you think is wrong or risky.
