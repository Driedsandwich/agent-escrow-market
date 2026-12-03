# Agent ENS names

The scripts use the official ENSv2 Sepolia registrar, registry and resolver implementations. The parent has its own UserRegistry and resolver. Each subname is a separate ENS token owned by its agent address and has a separate Permissioned Resolver. Each agent can update its own records. The parent registrant also has address and text write permission on those resolvers so it can provision names for agents whose signing keys are held elsewhere.

## Rehearse on Anvil

From the repository root, run this in one terminal.

```bash
cd integrations
npm ci
npm run fork
```

From the repository root in a second terminal, run this sequence. To publish the governed treasury, first run the [Bloxchain demo](../bloxchain/README.md) on the same fork and export the `BLOX_ACCOUNT_ADDRESS` it prints as `REQUESTER_TREASURY_ADDRESS`.

```bash
cd integrations
export RPC_URL=http://127.0.0.1:8545
export ENS_PARENT=aem-pay-on-pass-20261204.eth
export PROJECT_REPO_URL=https://github.com/Driedsandwich/agent-escrow-market
export ENS_REGISTER_IDENTITIES=1

npm run ens:register
npm run ens:records
npm run ens:read
```

| Command | What it does |
| --- | --- |
| `npm run ens:register` | Deploys official resolver and registry proxies, commits for an available parent, mines to the minimum commitment age, pays the token fee, and registers the parent and all four owned subnames. It sets coin-type 60 addresses and checks forward resolution. |
| `npm run ens:records` | Writes text records. With `ENS_REGISTER_IDENTITIES=1`, each agent signs locally to register a real on-fork ERC-8004 identity whose metadata advertises its ENS name and MCP URL. Each owner writes the corresponding ENSIP-25 attestation. An available signer sets its primary name using the documented Ethereum reverse registrar. |
| `npm run ens:read` | Checks on-chain ownership and forward resolution, reads the primary name and text records from the Universal Resolver, and verifies the attestation against the ERC-8004 entry. It verifies the ENS claim in inline registration metadata and labels external metadata URIs as external. |

Fork mode uses unlocked accounts by index if address variables are absent. The defaults are 6 for the parent registrar, 0 for requester, 3 for worker-a, 4 for worker-b, and 5 for evaluator. Override with `ENS_REGISTRAR_ADDRESS`, `REQUESTER_ADDRESS`, `WORKER_A_ADDRESS`, `WORKER_B_ADDRESS`, and `EVALUATOR_ADDRESS`. A given address outside the unlocked account list can receive a subname and forward record. It needs its own signer for a primary name or a new identity attestation. Contract addresses need to accept ERC-1155 safe mints to own a name. The rehearsal used the requester EOA for ownership, forward and reverse records, and published the governed BasicAccount separately as its treasury.

## Text records

| Key | Meaning |
| --- | --- |
| `description` | Human-readable job in the pay-on-pass market. |
| `url` | Repository URL from `PROJECT_REPO_URL`. The fork log uses the supplied local Git bundle because the checkout has a local origin. |
| `aem.role` | `requester`, `worker`, or `evaluator`. |
| `aem.mcp.endpoint` | HTTP(S) endpoint for that agent. Override with `REQUESTER_MCP_URL`, `WORKER_A_MCP_URL`, `WORKER_B_MCP_URL`, and `EVALUATOR_MCP_URL`. The default fork URLs are demo values on loopback. These scripts publish and resolve the URLs. The market's MCP service is separate. |
| `aem.treasury` | Optional requester-only governed account address from `REQUESTER_TREASURY_ADDRESS`. |
| `aem.erc8004.agentId` | Optional discovery hint for the ERC-8004 ID, as a decimal string. The registry is the official Sepolia IdentityRegistry. |
| `agent-registration[<registry>][<agentId>]` | ENSIP-25 attestation. The registry identifier is the ERC-7930 interoperable address and the value is `1`. Consumers should treat any nonempty value as the attestation, as specified by ENSIP-25. |

For example, Sepolia chain ID `11155111` encodes as `aa36a7`. Its ERC-7930 header and address length yield the prefix `0x0001000003aa36a714` followed by the 20-byte registry hex. The scoped `aem.*` records are project conventions. ENSIP-25 defines only the attestation key and its semantics. [ENSIP-25](https://docs.ens.domains/ensip/25/), [ERC-7930](https://eips.ethereum.org/EIPS/eip-7930)

## Later on public Sepolia

The rehearsal sent all transactions to Anvil. To run publicly later, choose an available name and set actual repository and MCP URLs. Provide public addresses for all four agents and load `ENS_REGISTRAR_PRIVATE_KEY` from a secret store into the environment. Give that account Sepolia ETH for gas. If you later enable agent-signed records, each participating agent also needs Sepolia ETH for its writes. For convenience, these Bash commands read the parent key with input echo disabled.

```bash
cd integrations
export ENS_MODE=sepolia
export RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
export ENS_PARENT='<available-parent>.eth'
export PROJECT_REPO_URL='https://<actual-public-repository>'
export REQUESTER_ADDRESS='0x...'
export WORKER_A_ADDRESS='0x...'
export WORKER_B_ADDRESS='0x...'
export EVALUATOR_ADDRESS='0x...'
export REQUESTER_MCP_URL='https://<requester-mcp>'
export WORKER_A_MCP_URL='https://<worker-a-mcp>'
export WORKER_B_MCP_URL='https://<worker-b-mcp>'
export EVALUATOR_MCP_URL='https://<evaluator-mcp>'
unset ENS_REGISTER_IDENTITIES REQUESTER_TREASURY_ADDRESS
read -rsp 'Registrar private key: ' ENS_REGISTRAR_PRIVATE_KEY
export ENS_REGISTRAR_PRIVATE_KEY
printf '\n'

npm run ens:register
npm run ens:records
npm run ens:read
unset ENS_REGISTRAR_PRIVATE_KEY
```

- The registrar reads the live commitment window and waits for Sepolia block timestamps. At the fork block the minimum age was **60 seconds**, the exclusive maximum was **86,400 seconds**, and this one-year name cost **8.000021 MockUSDC** with zero premium. The script requotes the fee and mints the difference in official test MockUSDC if needed. The parent signer pays actual Sepolia ETH gas and the registrar spends the approved token fee. A public name's availability and fee depend on live state. If a process stops after committing, an optional environment-supplied `ENS_COMMIT_SECRET` lets a rerun reuse the still-valid commitment. Parent and child expiry in the demo use the same timestamp. [ENS ETH Registrar](https://docs.ens.domains/ensv2/eth-registrar/), [ENS test funds](https://docs.ens.domains/ensv2/tutorial-app-developers/#getting-test-funds)
- For primary names provide the corresponding `REQUESTER_PRIVATE_KEY`, `WORKER_A_PRIVATE_KEY`, `WORKER_B_PRIVATE_KEY`, or `EVALUATOR_PRIVATE_KEY` when running `ens:records`. Match each key to the public address. For ENSIP-25 on public Sepolia, first ensure that agent's existing ERC-8004 registration metadata lists the matching ENS name as an ENS service, then supply its `REQUESTER_AGENT_ID`, `WORKER_A_AGENT_ID`, `WORKER_B_AGENT_ID`, or `EVALUATOR_AGENT_ID` and owner key. The fork-only auto registration flag is intentionally disabled for public runs. [ENSv2 reverse resolution](https://docs.ens.domains/ensv2/reverse-resolution/), [ERC-8004](https://eips.ethereum.org/EIPS/eip-8004)
- Set `REQUESTER_TREASURY_ADDRESS` to the separately minted public BasicAccount when it exists. Fork treasury addresses and agent IDs have meaning on the fork only.
