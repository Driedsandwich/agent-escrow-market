# Bloxchain governed requester

The demo mints the official BasicFactory's BasicAccount and funds it with 10 MockUSDC. The owner, broadcaster and recovery wallets are distinct, and the clone's on-chain timelock is 86,400 seconds. The owner signs typed EIP-712 data using the SDK. The broadcaster submits the immediate guard and RBAC batches and the guarded calls.

## Rehearse on Anvil

From the repository root, start Anvil in one terminal.

```bash
cd integrations
npm ci
npm run fork
```

In a second terminal, from the repository root, run the demo.

```bash
cd integrations
export RPC_URL=http://127.0.0.1:8545
npm run bloxchain
```

The script selects Anvil account indices 0, 1, 2 and 8 for the self-minting owner, broadcaster, recovery and refused recipient, respectively. Override them with `BLOX_OWNER_ADDRESS`, `BLOX_BROADCASTER_ADDRESS`, `BLOX_RECOVERY_ADDRESS` and `BLOX_REFUSED_RECIPIENT`. The script prints `BLOX_ACCOUNT_ADDRESS` for the ENS requester treasury record. It requires a loopback Anvil fork.

## Operations and evidence

1. Mint directly from the owner EOA. Verify the factory recognizes the clone, then verify the configured owner, broadcaster, recovery and one-day timelock.
2. Deploy `MarketStandIn.sol` and mint test USDC to the account.
3. Submit immediate guard and RBAC batches. The guard whitelist pairs `approve(address,uint256)` with MockUSDC and `fundTask(uint256)` with the stand-in. The RBAC batch grants the owner signing permission and the broadcaster execution permission for those selectors.
4. The account approves exactly 3 MockUSDC for the stand-in and calls `fundTask(3000000)`. The stand-in pulls the 3 tokens from the account. The script checks the consumed allowance, recipient contract balance and task funding state.
5. The account attempts `MockUSDC.transfer(recipient, 1000000)`. Bloxchain checks the ERC-20 contract as the target, and the recipient is an argument. The `transfer` selector's whitelist is empty and the broadcaster has no `transfer` grant, so the transaction reverts with `NoPermission(broadcaster)`. The script mines the refused transaction, decodes the actual trace and checks all three balances.

Every mined step logs the receipt gas, block, status and hash. Immediate meta-transactions also report the inner execution result. Off-chain signatures and reads use no on-chain gas. The full run is in [the Bloxchain transcript](../logs/bloxchain.txt).

| Mined step | Gas used |
| --- | ---: |
| BasicFactory self-owner mint | 16,152,497 |
| Deploy market stand-in | 349,208 |
| Mint MockUSDC to BasicAccount | 51,369 |
| Guard configuration | 2,035,616 |
| Role configuration | 1,982,097 |
| Approve MockUSDC to stand-in | 473,209 |
| Call stand-in fundTask | 461,323 |
| Refused ERC-20 transfer | 61,217 |
| Total | **21,566,536** |

The guard matches contract address and selector for these calls. The signing application must enforce spender and amount constraints on ERC-20 `approve`. The demo supplies the stand-in and the exact budget. The owner and broadcaster together can change the policy through the protocol's governance path. [GuardController documentation](https://github.com/PracticalParticle/Bloxchain-Protocol/blob/main/docs/guard-controller.md)

## Later on public Sepolia

- Fund the self-minting owner EOA with Sepolia ETH for the mint and setup transactions it sends. Fund the broadcaster separately for relay gas. The recovery account needs gas when it actually submits a transaction. Fund the minted BasicAccount with the real market's ERC-20 and use the ERC-8183 contract's deployed address and selectors in place of the stand-in.
- The official deployment catalog recommends a **100,000,000 gas limit** for the currently advertised Sepolia mint path. The Anvil non-deterministic mint used about **16.15 million gas** on this fork. The catalog records about **76.7 million** for a deterministic mint on public Sepolia with Glamsterdam gas rules. Check the live RPC's gas limit, estimate and fee before funding the owner. [Official deployment catalog](https://github.com/PracticalParticle/Bloxchain-Protocol/blob/main/official-deployed-addresses.json)
- The one-day timelock applies to the direct delayed-approval path. The signed immediate path requires both roles and can execute as soon as the broadcaster's transaction is included. Public fees and inclusion apply to both paths. A mined refused transaction still consumes gas.
