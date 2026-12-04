# Run the market on Tachi Signet

Use Node 22, pnpm 10.12.1, npm, Foundry and `jq`. The evaluator also needs its usual Docker runner image. Run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm -r build
npm --prefix integrations/tachi ci
npm --prefix integrations/tachi run check
npm --prefix integrations/tachi test
```

Initialize any contract submodules with `git submodule update --init --recursive`. If the checkout has no submodule entries and `contracts/lib` is missing, install the dependencies before building.

```sh
(cd contracts && forge install --no-git foundry-rs/forge-std@v1.17.0 OpenZeppelin/openzeppelin-contracts@v5.7.0)
forge build --root contracts
```

## Create and fund Signet identities

Use separate funded identities for the deployer, requester, worker and evaluator. Keep each key in its role's shell or secret store. Create a fresh 32-byte scalar and derive its public addresses with the identity command. Repeat the two key commands if the identity check rejects an odd-Y key. Even-Y keeps the Tachi EVM address equal to the address that the existing apps derive with viem. The command displays only the x-only public key, Signet Tachi address and EVM address. For a BIP-86 wallet, use the tweaked output scalar for the intended Tachi output key. [Tachi EVM setup](https://docs.tachibtc.com/evm/#setup) · [SDK x-only address derivation](https://github.com/tachibtc/tachi-sdk-ts/blob/0b8dbf62e7fca51abf63502d09b887bc5d605d9d/src/evm.ts#L260-L289)

```sh
set +x
export TACHI_PRIVATE_KEY
TACHI_PRIVATE_KEY="$(openssl rand -hex 32)"
npm --silent --prefix integrations/tachi run identity -- --require-even-y
```

Ask the hackathon operator for a **Tachi Signet ledger transfer** to each printed `tb1p…` address or x-only public key. If funding from Bitcoin Signet, get Signet BTC from a faucet or the organizer, deposit it with the Taurus Signet wallet following the vault walkthrough, wait for confirmation and register the deposit on Tachi. Use a ledger transfer if the resulting VTXOs belong to a different key. Verify the signer has **unspent, unlocked VTXOs** before running any write command. The deposit and funding flow still needs a funded operator check. [Vault walkthrough](https://docs.tachibtc.com/vtxo-quickstart/#minute-1015--deposit) · [Register the deposit](https://docs.tachibtc.com/vtxo-quickstart/#3-register-the-vtxo-on-the-tachi-ledger) · [Ledger transfers](https://docs.tachibtc.com/vault/vtxo/#ledger-transfers)

```sh
export AEM_RPC_URL=https://rpc-signet.tachibtc.com
TACHI_PUBKEY="$(npm --silent --prefix integrations/tachi run identity -- --require-even-y | jq -r .pubkey)"
curl -fsSG "$AEM_RPC_URL/tachi_addressVtxos" --data-urlencode "address=$TACHI_PUBKEY" \
  | jq '[.vtxos[]? | select(.spent == false and .locked == false) | .amount] | add // 0'
```

The documented public Signet EVM flow uses the local signing key as its credential. It requires no API key for the endpoints this integration uses. The unauthenticated reads were verified live. Broadcast admission and any current restrictions on Signet deposit or faucet access still need a funded check. [Signet walkthrough](https://docs.tachibtc.com/evm/#step-2-connect-and-find-your-addresses) · [Broadcast reference](https://docs.tachibtc.com/api-reference/#broadcasttxsynctx)

## Deploy

With the deployer's funded `TACHI_PRIVATE_KEY` in the environment, run this from the repository root.

```sh
npm --prefix integrations/tachi run deploy
jq . integrations/tachi/deployment.json
```

The script checks the network, reads the Cancun bytecode from `forge build`, then deploys TestUSD, AgenticCommerce with the token address, and PayOnPassHook with the core address. It prints the mined addresses, gas, fee and height. It checkpoints each successful deployment in `deployment.json` and sets `complete` after all three. If interrupted, reconcile any printed pending hash in the Signet explorer before starting a new deployment. Preserve the checkpoint by moving it aside before making a fresh attempt.

Read-only Signet deployment simulations at the 1,000,000 gas cap give these expected execution fees at 1 millisat/gas. Constructor address bytes can change intrinsic gas slightly. [Tachi gas and refunds](https://docs.tachibtc.com/evm/#what-it-costs)

| Contract | Simulated gas | Estimated fee |
| --- | ---: | ---: |
| TestUSD | 482,005 | 483 sats |
| AgenticCommerce | 983,750 | 984 sats |
| PayOnPassHook | 985,546 | 986 sats |
| **Total** | **2,451,301** | **2,453 sats** |

Fund the deployer with around **4,000 unlocked Signet sats** for overhead and room to retry. The largest market calls described in the project use about **600 sats** each at that price. The actual job cost depends on the submitted calldata and receipts. Any Bitcoin L1 deposit fee is separate.

## Configure the evaluator and agents

After the manifest says `complete: true`, use these settings for each Node process that uses `MarketClient`. Keep `AEM_RPC_URL` on the raw Tachi origin. Load the absolute preload path from the repository root.

```sh
export AEM_RPC_URL=https://rpc-signet.tachibtc.com
export AEM_CHAIN_ID=1413695561
export AEM_CORE_ADDRESS="$(jq -r .contracts.AgenticCommerce.address integrations/tachi/deployment.json)"
export AEM_HOOK_ADDRESS="$(jq -r .contracts.PayOnPassHook.address integrations/tachi/deployment.json)"
export AEM_FROM_BLOCK="$(jq -r .contracts.AgenticCommerce.height integrations/tachi/deployment.json)"
export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--import=$PWD/integrations/tachi/preload.mjs"
```

Start the evaluator in its own shell with the evaluator's `TACHI_PRIVATE_KEY`. Use the evaluator's printed Tachi EVM address when creating the job.

```sh
docker build -t aem-runner:python3.12-pytest8.4.2 runner
export EVALUATOR_PRIVATE_KEY="0x${TACHI_PRIVATE_KEY#0x}"
export AEM_POLL_MS=10000
pnpm --filter @aem/evaluator start
```

In each requester, worker or MCP process's environment, set `TACHI_PRIVATE_KEY` and the existing app's signer variable to the same role key. The MCP signer variable is `AEM_AGENT_PRIVATE_KEY` with a `0x` prefix. A read-only MCP process can omit both. The same startup commands and job flow apply. Give the Signet job time for block commits, reveal and evaluation.

Mint demo tokens to the requester once before funding a job. This command uses the requester's funded signer and mints 100 tUSD with six decimal places.

```sh
(
  cd integrations/tachi
  node --import ./preload.mjs --input-type=module - <<'JS'
import { readFile } from "node:fs/promises";
import { encodeFunctionData, parseAbi } from "viem";
import { TachiSigner } from "./driver.ts";
import { TachiRpc } from "./rpc.ts";

const { contracts } = JSON.parse(await readFile("deployment.json", "utf8"));
const signer = new TachiSigner(new TachiRpc(process.env.AEM_RPC_URL), process.env.TACHI_PRIVATE_KEY);
const abi = parseAbi(["function mint(address to, uint256 amount)"]);
const data = encodeFunctionData({ abi, functionName: "mint", args: [signer.address, 100_000_000n] });
const receipt = await signer.send({ to: contracts.TestUSD.address, data });
if (receipt.status !== "success") throw new Error(`Mint reverted in ${receipt.transactionHash}`);
console.log(receipt.transactionHash);
JS
)
```

## Configure the board

Start the read-only RPC bridge in a separate shell with `AEM_RPC_URL` and `AEM_FROM_BLOCK` set as above. The board uses the bridge URL as its live RPC URL, chain ID 1413695561, and the same core and hook addresses. For a board hosted over HTTPS, serve the bridge behind an HTTPS endpoint reachable by the browser.

```sh
npm --prefix integrations/tachi run board-rpc
# Configure the local board's live RPC URL as http://127.0.0.1:8546/
```

The bridge uses the configured deployment height to bound log scans even if the board omits a starting height. All clients on an IP share Signet's roughly 60-per-minute `evmCall` budget. The board package and the agents were in parallel development in this checkout. The bridge was exercised with viem over HTTP and the full UI and agent wiring still need to be exercised together. [Tachi rate limit](https://docs.tachibtc.com/evm/#things-to-know)
