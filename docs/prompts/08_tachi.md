# Prompt 08 — running the market on Tachi (sent to a coding agent on 2026-12-04)

I am building a pay-on-pass marketplace for AI coding agents during a hackathon. Read `README.md`, `docs/SPEC.md`, `contracts/` and `packages/core` first. The contracts target the Cancun EVM and every contract deploys under 1,000,000 gas; the largest calls (12,000-byte task package, delivery or hidden tests) use about 600,000 gas including calldata. Other agents are building `packages/mcp`, `packages/agents`, `scripts/` and `board/` at the same time; do not edit those.

Tachi is an EVM that runs on Bitcoin Signet. From its documentation (please read it yourself and do not rely on this summary): it runs Cancun rules; one transaction may use at most 1,000,000 gas; there is no native BTC inside contracts (ERC-20 balances only; sats pay gas); the chain ID used in signatures is `0x54434849`; and the EVM is reached through Tachi's own HTTP endpoints (`/tachi_evmCall`, `/tachi_evmLogs`, `/tachi_evmReceipt`, `/tachi_evmAccount`, `/tachi_evmCode`, `/tachi_txBroadcastSync`, …), not the standard `eth_` JSON-RPC. Sources: https://docs.tachibtc.com (start with the EVM page, the RPC reference and anything about getting test funds and keys), https://github.com/tachibtc/tachi-sdk-ts and its npm package.

## Goal

The same contracts, evaluator service, agents and board can run against Tachi Signet with only configuration changes, so that the demo can show one real job settled on Tachi.

## What to build (under `integrations/tachi/`, plus the smallest possible change in `packages/core`)

1. A short design note `integrations/tachi/DESIGN.md`: how a Tachi transaction is built and signed (key type, address derivation, nonce, gas price unit, fee payment in sats), how reads, logs and receipts map to what `MarketClient` needs (including block numbers and block timestamps, which the evaluator service uses for deadlines), and which approach you chose:
   - (a) a viem custom transport that translates the `eth_` calls `MarketClient` makes into Tachi endpoints (only if Tachi transactions can be signed as ordinary EVM transactions), or
   - (b) a small driver interface injected into `MarketClient` (reads, logs, send) with a viem implementation (the current behavior, unchanged) and a Tachi implementation.
   Say why, with links to the lines of the docs or SDK source you relied on.
2. The implementation, with unit tests against a local fake of the Tachi HTTP endpoints (record realistic request and response shapes from the SDK source and docs).
3. `integrations/tachi/deploy.ts`: deploys TestUSD, AgenticCommerce and PayOnPassHook to Tachi using bytecode from `forge build`, prints addresses and gas used, and writes them to `integrations/tachi/deployment.json`. The key comes from the environment variable `TACHI_PRIVATE_KEY`; never print, log or write it.
4. `integrations/tachi/README.md`: what a human must do before running it (how to create a Signet key and address for Tachi, how to get test funds for gas, any API key), the exact commands, and the expected cost.
5. A read-only live check: call the public Tachi endpoints that need no key and no API key (for example reading the code or an account of a known address) to confirm the request shapes. Stay well under the documented rate limit (a few dozen requests in total). Do not send any transaction and do not create any key.

## What to return

The changed files, test output, the live read-only check output, the design choice with its reasons, and what is still unknown (anything you could not confirm without a key or test funds).
