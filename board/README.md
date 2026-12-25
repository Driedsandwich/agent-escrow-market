# PaidOnPass board

Run from the repository root with Node 22 and pnpm 10.12.1.

```sh
pnpm install
pnpm --filter @aem/core build
pnpm --filter @aem/board dev
pnpm --filter @aem/board build
pnpm --filter @aem/board test
pnpm --filter @aem/board exec playwright install chromium
pnpm --filter @aem/board test:e2e
```

The built site is in `board/dist`. It starts in replay mode and reads `snapshot.json` next to `index.html`, captured from a full local run (Anvil, Docker evaluator, Claude Code as the honest worker's solver; no ENS names on the local chain, so addresses are shown). The test fixture with example names is `board/test/fixtures/sample-snapshot.json`. The Pages workflow is kept in `docs/deploy/github-pages-workflow.yml` and does not run from there. Copy it to `.github/workflows/` and set GitHub Actions as the Pages publishing source, and it builds and uploads that directory on pushes to `main`.

## Live and snapshot capture

Use a configuration like this for a deployed market.

```json
{
  "mode": "live",
  "rpcUrl": "http://127.0.0.1:8545",
  "chainId": 31337,
  "coreAddress": "0x1111111111111111111111111111111111111111",
  "hookAddress": "0x2222222222222222222222222222222222222222",
  "fromBlock": "0",
  "logBlockSpan": "2000",
  "snapshot": "./snapshot.json"
}
```

Set `fromBlock` to the core deployment block on public chains. Use an HTTPS RPC that allows requests from the Pages origin, and keep credentials out of the published config. Ethereum mainnet and Sepolia use the ENS Universal Resolver. On another chain, set the optional `ensRpcUrl` to a mainnet or Sepolia RPC to resolve the same addresses there. For a local Sepolia fork with registered names, set `ensRpcUrl` to the fork's RPC URL.

For a static replay, save the live settings in a separate file. Capture a snapshot after the demo, then build with `board/public/config.json` still in replay mode.

```sh
pnpm --filter @aem/board snapshot /absolute/path/to/live-config.json
pnpm --filter @aem/board build
```

The capture command defaults to `board/public/snapshot.json`. Pass a second path to write elsewhere. A build picks up the first fenced MCP JSON configuration in `packages/mcp/README.md`, with a fenced Codex TOML configuration as a fallback.
