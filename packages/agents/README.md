# Demo agents

The requester and worker run directly against `MarketClient`. The local demo starts a requester and two workers with distinct Anvil accounts. It uses the existing evaluator service with its own account.

## Run the local market

Use Node 22, pnpm 10.12.1, Bash 4+, Python 3, Foundry (`anvil` and `forge`), and a local Docker daemon. From the repository root, install the workspace packages and initialize the Foundry libraries.

```sh
pnpm install
git submodule update --init --recursive
```

If your checkout has no Foundry submodule entries, install the libraries from the contract directory.

```sh
(cd contracts && forge install --no-git foundry-rs/forge-std@v1.9.7 OpenZeppelin/openzeppelin-contracts@v5.7.0)
```

```sh
scripts/demo-local.sh
```

The demo builds the evaluator image, starts a fresh local chain on an available port, and prints a summary after checking bids, reports, funding and settlement events, and token balances. By default the command worker uses `scripts/fixture-solver.sh` for both fixture titles, so the scenario can run without an LLM. To use your own trusted command, set `AEM_SOLVER_CMD` before starting the script. Worker-a still needs to achieve the expected test counts for job 2. To let Claude Code write the code, set `AEM_SOLVER_CMD=scripts/claude-solver.sh` (it runs `claude -p` with no tools in an empty temporary folder; `AEM_CLAUDE_MODEL` picks the model).

Set `AEM_DEMO_LOG_DIR` to choose where the demo writes its JSONL agent logs. By default it prints and retains a temporary log directory. On Docker Desktop or Colima, set `AEM_WORK_DIR` as described in the root README.

## Run a role independently

Build with `pnpm -r build`, set the variables, then run `pnpm --filter @aem/agents requester` or `pnpm --filter @aem/agents worker`. All roles use the MCP package's chain variables, including a required `AEM_AGENT_PRIVATE_KEY` for their own signer. Specify `AEM_POLL_MS` for the polling interval, `AEM_AGENT_NAME` for the log prefix, and `AEM_LOG_FILE` for the JSONL path. The default file is `~/.local/state/aem/agents/<name>.jsonl`. Set `AEM_TOKEN_DECIMALS` and `AEM_TOKEN_SYMBOL` to display prices in the demo logs. Amount inputs and JSONL amount fields use the token's smallest units.

| Role | Variable | Meaning |
|---|---|---|
| Requester | `AEM_TASK_PATH`, `AEM_HIDDEN_TESTS_PATH` | Task and hidden-test JSON files. The requester generates a new salt. |
| Requester | `AEM_MAX_BUDGET`, `AEM_EVALUATOR_ADDRESS` | Maximum budget and evaluator address. |
| Requester | `AEM_BID_SECONDS`, `AEM_DELIVERY_SECONDS`, `AEM_REVEAL_SECONDS` | Block-time durations. Defaults are 30, 90, and 30. |
| Worker | `AEM_BID_STRATEGY` | `fixed` (default) uses `AEM_BID_AMOUNT`. `fraction` uses `AEM_BID_BPS` basis points of the maximum budget, rounded down in token units. |
| Worker | `AEM_JOB_TITLE`, `AEM_WAIT_FOR_BID` | Optional exact title filter. Set the latter to `1` to bid only after a first bid exists. |
| Worker | `AEM_SOLVER_MODE` | `command` (default) or `shortcut`. |
| Worker | `AEM_SOLVER_CMD` | Trusted shell command that reads the prompt on stdin and writes only the entrypoint source to stdout. |

The shortcut statically reads simple single-argument literal equality assertions and `pytest.raises(ValueError)` cases. It generates a lookup solution and raises `ValueError` on unseen inputs. The command solver runs on the worker's host and receives task content from the chain. Use a solver configuration appropriate for processing untrusted prompts. The requester keeps its reveal salt in memory for the duration of its one-job run. Use the MCP tools for a posting flow that persists reveal material across restarts.
