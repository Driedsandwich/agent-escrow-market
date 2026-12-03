# Sepolia fork integrations

Run these scripts on Node.js 22.18 or later. The npm lockfile pins Viem, the Bloxchain SDK and contracts, the Solidity compiler, and Anvil.

From the repository root, start the fork in one terminal and leave it running.

```bash
cd integrations
npm ci
npm run fork
```

In another terminal, also from the repository root, run the Bloxchain demo first so ENS can publish its requester treasury address. For a different checkout, set `PROJECT_REPO_URL` to that project's repository URL.

```bash
cd integrations
set -e -o pipefail
export RPC_URL=http://127.0.0.1:8545
export ENS_PARENT=aem-pay-on-pass-20261204.eth
export PROJECT_REPO_URL=https://github.com/Driedsandwich/agent-escrow-market
export ENS_REGISTER_IDENTITIES=1
mkdir -p logs

npm run bloxchain 2>&1 | tee logs/bloxchain.txt
export REQUESTER_TREASURY_ADDRESS="$(sed -n 's/^BLOX_ACCOUNT_ADDRESS=//p' logs/bloxchain.txt)"
npm run ens:register 2>&1 | tee logs/ens-register.txt
npm run ens:records 2>&1 | tee logs/ens-records.txt
npm run ens:read 2>&1 | tee logs/ens-read.txt
npm run check
```

The supplied command forks Sepolia at block **12,264,353** using PublicNode for upstream state. It binds Anvil to loopback and generates fresh unlocked accounts each time. The public-network state at this block includes EIP-7702 delegations on Anvil's standard development addresses. Those delegations caused an ENS ERC-1155 mint to revert in the first attempt. The fresh mnemonic avoids those inherited delegations.

The attached run used port `8547` because the diagnostic Anvil process occupied the default port. For the same port, use `npm run fork -- --port 8547` and `RPC_URL=http://127.0.0.1:8547`.

- [ENS setup, record keys, and public Sepolia differences](ens/README.md)
- [Bloxchain setup, gas, and policy limits](bloxchain/README.md)
- [Official documentation and source revisions](SOURCES.md)
- Full run transcripts for [Bloxchain](logs/bloxchain.txt), [ENS registration](logs/ens-register.txt), [ENS records](logs/ens-records.txt), and [ENS readback](logs/ens-read.txt).
