import { JobStatus, MarketClient, erc8183Abi, payOnPassHookAbi } from "@aem/core";
import { BaseError, createPublicClient, erc20Abi, getAbiItem, http, isAddressEqual, parseAbi } from "viem";
import type { Address } from "viem";
import { mainnet, sepolia } from "viem/chains";
import { ens as ensDeployment } from "../../integrations/ens/deployments.ts";
import { parseSnapshot } from "./data.ts";
import type { Job, LiveConfig, Snapshot } from "./data.ts";

const bidPlaced = getAbiItem({ abi: payOnPassHookAbi, name: "BidPlaced" });
const jobFunded = getAbiItem({ abi: erc8183Abi, name: "JobFunded" });
const paymentReleased = getAbiItem({ abi: erc8183Abi, name: "PaymentReleased" });
const refunded = getAbiItem({ abi: erc8183Abi, name: "Refunded" });
const reverseAbi = parseAbi([
  "function reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)",
]);
const emptyArtifacts = { task: null, delivery: null, hidden: null, report: null };

export function createLiveSource(config: LiveConfig) {
  const fromBlock = BigInt(config.fromBlock ?? 0);
  const span = config.logBlockSpan ? BigInt(config.logBlockSpan) : undefined;
  const market = new MarketClient({ ...config, fromBlock, logBlockSpan: span });
  const client = market.publicClient;
  const ensUrl = config.ensRpcUrl ?? (
    config.chainId === mainnet.id || config.chainId === sepolia.id ? config.rpcUrl : null
  );
  const ens = ensUrl && createPublicClient({
    transport: http(ensUrl, { retryCount: 0, timeout: 2_000 }),
  });
  const names = new Map<Address, { name: string | null; expires: number }>();

  async function readRanges<T>(head: bigint, read: (from: bigint, to: bigint) => Promise<readonly T[]>) {
    const logs: T[] = [];
    for (let from = fromBlock; from <= head;) {
      const end = span ? from + span - 1n : head;
      const to = end < head ? end : head;
      logs.push(...await read(from, to));
      from = to + 1n;
    }
    return logs;
  }

  async function resolveNames(addresses: Set<Address>) {
    if (!ens) return {};
    const entries = await Promise.all([...addresses].map(async (address) => {
      const cached = names.get(address);
      if (cached && cached.expires > Date.now()) return [address, cached.name] as const;
      // The Universal Resolver checks that the primary name resolves back to this address.
      const name = await ens.readContract({
        address: ensDeployment.universalResolver,
        abi: reverseAbi,
        functionName: "reverse",
        args: [address, 60n],
      }).then(([primary]) => primary || null).catch(() => null);
      names.set(address, { name, expires: Date.now() + (name ? 300_000 : 30_000) });
      return [address, name] as const;
    }));
    return Object.fromEntries(entries.filter(([, name]) => name));
  }

  return {
    async read(): Promise<Snapshot> {
      const [chain, blockNumber] = await Promise.all([
        client.getChainId(),
        client.getBlockNumber({ cacheTime: 0 }),
      ]);
      if (chain !== config.chainId) throw new Error(`Expected chain ${config.chainId}, got ${chain}`);

      const [block, tokenAddress, hookCore, chainJobs, bids, ledger] = await Promise.all([
        client.getBlock({ blockNumber }),
        client.readContract({ address: market.coreAddress, abi: erc8183Abi, functionName: "paymentToken", blockNumber }),
        client.readContract({ address: market.hookAddress, abi: payOnPassHookAbi, functionName: "core", blockNumber }),
        market.listJobs(blockNumber),
        readRanges(blockNumber, (fromBlock, toBlock) => client.getLogs({
          address: market.hookAddress, event: bidPlaced, fromBlock, toBlock, strict: true,
        })),
        readRanges(blockNumber, (fromBlock, toBlock) => client.getLogs({
          address: market.coreAddress, events: [jobFunded, paymentReleased, refunded], fromBlock, toBlock, strict: true,
        })),
      ]);
      if (!isAddressEqual(hookCore, market.coreAddress)) throw new Error("Market hook points to another core");

      const funding = new Set<bigint>();
      const settlements = new Map<bigint, NonNullable<Job["settlement"]>>();
      for (const event of ledger) {
        if (event.eventName === "JobFunded") {
          funding.add(event.args.jobId);
        } else {
          const paid = event.eventName === "PaymentReleased";
          settlements.set(event.args.jobId, {
            kind: paid ? "paid" : "refunded",
            amount: String(event.args.amount),
            recipient: paid ? event.args.provider : event.args.client,
          });
        }
      }
      const bidHistory = new Map<bigint, Job["bids"]>();
      for (const { args } of bids) {
        const bid = { bidder: args.bidder, amount: String(args.amount) };
        const history = bidHistory.get(args.jobId);
        if (history) history.push(bid);
        else bidHistory.set(args.jobId, [bid]);
      }
      const jobs: Job[] = [];
      const matchingJobs = chainJobs.filter((job) => isAddressEqual(job.hook, market.hookAddress));
      for (let offset = 0; offset < matchingJobs.length; offset += 8) {
        jobs.push(...await Promise.all(matchingJobs.slice(offset, offset + 8).map(async (job): Promise<Job> => {
          const [state, loaded] = await Promise.all([
            market.getMarket(job.id, blockNumber),
            market.getArtifacts(job.id, blockNumber).then((artifacts) => ({ artifacts })).catch((error: unknown) => {
              // A public participant can publish invalid JSON. Keep the job and its escrow facts visible.
              if (error instanceof BaseError) throw error;
              return { artifacts: emptyArtifacts, artifactsUnavailable: true };
            }),
          ]);
          const delivered = state.submittedAt !== 0n;
          return {
            id: String(job.id),
            status: job.status,
            title: loaded.artifacts.task?.title || shortTitle(job.description) || `Job #${job.id}`,
            budget: String(state.maxBudget),
            requester: job.client,
            evaluator: job.evaluator,
            winner: state.awarded ? job.provider : null,
            bidding: !state.opened ? "unopened"
              : block.timestamp < state.bidDeadline && job.status === JobStatus.Open ? "open" : "closed",
            bids: bidHistory.get(job.id) ?? [],
            funded: funding.has(job.id),
            delivered,
            hiddenRevealed: state.revealed,
            testing: (!!loaded.artifacts.report && funding.has(job.id)) || (delivered && (
              state.revealed || job.status === JobStatus.Completed || block.timestamp >= state.submittedAt + state.revealWindow
            )),
            settlement: settlements.get(job.id) ?? null,
            ...loaded,
          };
        })));
      }
      const addresses = new Set<Address>();
      for (const job of jobs) {
        for (const address of [job.requester, job.evaluator, job.winner, ...job.bids.map(({ bidder }) => bidder)]) {
          if (address) addresses.add(address.toLowerCase() as Address);
        }
      }
      const token = { address: tokenAddress, abi: erc20Abi, blockNumber } as const;
      const [symbol, decimals, resolvedNames] = await Promise.all([
        client.readContract({ ...token, functionName: "symbol" }),
        client.readContract({ ...token, functionName: "decimals" }),
        resolveNames(addresses),
      ]);
      return parseSnapshot({ version: 1, chainId: chain, token: { symbol, decimals }, names: resolvedNames, jobs });
    },
  };
}

// Until the task artifact loads, the on-chain description is the full job spec; show only its first sentence.
function shortTitle(description: string) {
  const first = description.trim().split(/(?<=\.)\s|\n/)[0] ?? "";
  return first.length > 60 ? `${first.slice(0, 59).trimEnd()}…` : first;
}
