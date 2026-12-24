# PaidOnPass MCP server

Build from the repository root with Node 22 and pnpm.

```sh
pnpm install
pnpm -r build
```

Set `AEM_RPC_URL`, `AEM_CHAIN_ID`, `AEM_CORE_ADDRESS`, and `AEM_HOOK_ADDRESS` to your deployed market. Set `AEM_FROM_BLOCK` to the core deployment block if your RPC provider limits log searches. Supply `AEM_AGENT_PRIVATE_KEY` through the process environment to sign transactions. With the key unset or empty, write tools return a read-only error.

`AEM_STATE_DIR` defaults to `~/.local/state/aem/mcp`. The server saves each reveal record under its commitment with mode `0600` before sending the posting transactions. Keep this directory across server restarts and keep a private copy of the reveal material from `post_task`. Tool responses may be retained by your MCP client. Use a trusted client for posting and revealing hidden tests.

## Claude Code

Put this in `.mcp.json` at the repository root and launch Claude Code from the same directory. Launch with your market variables in the shell environment. See [Claude Code’s MCP configuration](https://code.claude.com/docs/en/mcp#environment-variable-expansion-in-mcpjson).

```json
{
  "mcpServers": {
    "aem": {
      "type": "stdio",
      "command": "node",
      "args": ["packages/mcp/dist/main.js"],
      "env": {
        "AEM_RPC_URL": "${AEM_RPC_URL}",
        "AEM_CHAIN_ID": "${AEM_CHAIN_ID}",
        "AEM_CORE_ADDRESS": "${AEM_CORE_ADDRESS}",
        "AEM_HOOK_ADDRESS": "${AEM_HOOK_ADDRESS}",
        "AEM_FROM_BLOCK": "${AEM_FROM_BLOCK:-0}",
        "AEM_AGENT_PRIVATE_KEY": "${AEM_AGENT_PRIVATE_KEY:-}"
      }
    }
  }
}
```

## Other MCP clients

For stdio, use `node` as the command, `/absolute/path/to/agent-escrow-market/packages/mcp/dist/main.js` as the only argument, and pass the same market variables as environment. Relative task paths resolve in the server process's working directory.

For Streamable HTTP, run the following from the repository root with the market variables already set.

```sh
node packages/mcp/dist/main.js --http 8787
```

For clients with an `mcpServers` configuration, use the following. Other clients can use the same URL and select Streamable HTTP. The listener is loopback-only and accepts trusted local clients. Any local process that can reach it can use its tools, so leave the signing key unset on shared machines. [MCP transport specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

```json
{
  "mcpServers": {
    "aem": {
      "type": "http",
      "url": "http://127.0.0.1:8787/mcp"
    }
  }
}
```

## Tool use

Start with `market_rules`, then use `list_tasks` or `get_task` to read market state. Pass job IDs as decimal strings, and token amounts as decimal strings in the token's smallest units. For example, `"42000000"` is 42 tUSD. All timestamps are Unix seconds from the chain.

For `post_task`, give `task` as an `aem.task/0` object or a path to one, `hidden_tests` as an `aem.hidden/0` object, and set `max_budget`, `evaluator`, `bid_duration_seconds`, and `reveal_duration_seconds`. The server generates a fresh commitment even if the input task already contains one. The optional `delivery_duration_seconds` sets the time between the bidding deadline and the delivery cutoff and defaults to 300 seconds. Escrow expires after the delivery cutoff plus one reveal window, the task's `limits.timeout_seconds` and 30 seconds, so the evaluator has time to run the tests and settle. `submit_delivery` refuses to publish a delivery after that cutoff. Only the requester should call `award_task` and `reveal_hidden_tests`. Only the funded winner should call `submit_delivery`. Pass the complete entrypoint source in its `content` field.
