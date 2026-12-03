# Prompt 03 — ENS names and a Bloxchain governed account, rehearsed on a Sepolia fork (sent to a coding agent on 2026-12-04)

I am building a pay-on-pass marketplace for AI coding agents during a hackathon (see `README.md` and `docs/SPEC.md`). Two other agents are building `contracts/` and `packages/core` + `packages/evaluator` at the same time; do not edit those. Please build the integration scripts below under `integrations/` and rehearse them on a local anvil fork of Ethereum Sepolia. Nothing in this job may send a transaction to a public network: use only `anvil --fork-url https://ethereum-sepolia-rpc.publicnode.com` (or another public Sepolia RPC) and anvil's own unlocked development accounts. Read the official documentation and source code before writing anything, and cite the URLs you relied on in `integrations/SOURCES.md`.

## 1. ENS names for agents (`integrations/ens/`)

Goal: every agent in the market (one requester, two workers, one evaluator) has an ENS name on Sepolia that resolves to its address and tells other agents how to use it.

- Read the current ENS documentation for Sepolia, including the ENSv2 deployment notes (docs.ens.domains, "Sepolia runs the ENSv2 contracts") and ENSIP-25 (agent registry / AI agent identity). Use the contract addresses published by ENS for Sepolia; do not guess addresses.
- Script A (TypeScript with viem, or Foundry script): register one parent `.eth` name with the official registrar flow (commit, wait the minimum commitment age by advancing anvil time, register), set its resolver, then create four subnames (`requester`, `worker-a`, `worker-b`, `evaluator`) owned by and resolving to four given addresses.
- Script B: set text records on each subname: `description`, `url` (the project repo), and records that describe the agent for machines, for example the MCP endpoint and the agent's role. Follow ENSIP-25 for whatever it specifies; for anything it does not cover, use clearly namespaced keys and document them.
- Script C: read everything back (forward resolution, reverse resolution if the docs support setting it, text records) and print it.
- Make the scripts parameterized by RPC URL and addresses so the same scripts can later run against real Sepolia with a real funded account supplied through an environment variable (never hard-coded, never logged).

## 2. Bloxchain governed account (`integrations/bloxchain/`)

Goal: the requester agent's funds live in a Bloxchain governed account that may only call the market contracts, so that the demo can show one allowed operation and one refused operation.

- Read the official Bloxchain-Protocol repository (github.com/PracticalParticle/Bloxchain-Protocol: README, docs/getting-started.md, docs/guard-controller.md, docs/meta-transactions.md, official-deployed-addresses.json) and the `@bloxchain/sdk` package.
- On the Sepolia fork, mint a BasicAccount from the official BasicFactory (self-owner mint as the docs require; owner, broadcaster and recovery are three different anvil accounts; time-lock 1 day).
- Configure it through the immediate meta-transaction path (owner signs, broadcaster submits; no waiting for the time-lock): whitelist one target contract and the function selectors `approve(address,uint256)` on an ERC-20 and one function on a stand-in contract that represents the market (deploy a tiny stand-in on the fork; the real market contract is being written elsewhere).
- Show the allowed path: the account approves the ERC-20 to the stand-in and calls the whitelisted function.
- Show the refused path: the account tries to transfer the ERC-20 to an address that is not whitelisted, and the call reverts with the protocol's error (`TargetNotWhitelisted` or `NoPermission`, whichever the protocol raises). Print the decoded revert.
- Record the gas used by each step.

## What to return

- The scripts, a `README.md` per folder with exact commands, and `integrations/SOURCES.md`.
- The full console output of one run of each script on the fork.
- Anything that will be different on real Sepolia (fees, waiting times, funding needed), and any blocker you found.
