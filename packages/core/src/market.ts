import {
  createPublicClient, createWalletClient, defineChain, encodeAbiParameters, encodeFunctionData,
  getAbiItem, getAddress, http, isAddressEqual, parseEventLogs, size, zeroAddress, zeroHash,
} from "viem";
import type {
  Abi, Account, Address, ContractFunctionArgs, ContractFunctionName, Hex, Log, PublicClient, TransactionReceipt,
} from "viem";
import { erc20Abi, erc8183Abi, openParamsAbi, payOnPassHookAbi } from "./abi.js";
import {
  decodeJson, deliverySchema, encodeArtifact, hashBytes, hiddenRevealSchema, hiddenTestsCommitment,
  hiddenTestsSchema, reportSchema, taskSchema, validateDelivery,
} from "./artifacts.js";
import type { Delivery, HiddenReveal, HiddenTests, Report, Task } from "./artifacts.js";

export enum JobStatus {
  Open, Funded, Submitted, Completed, Rejected, Expired,
}

export interface MarketClientOptions {
  rpcUrl: string;
  chainId: number;
  coreAddress: Address;
  hookAddress: Address;
  account?: Account | Address;
  fromBlock?: bigint;
  logBlockSpan?: bigint;
  driver?: MarketDriver;
}

export type MarketReceipt = Pick<TransactionReceipt, "transactionHash" | "status" | "gasUsed" | "blockNumber" | "contractAddress"> & {
  logs: Log[];
};

export interface MarketDriver {
  publicClient: PublicClient;
  accountAddress?: Address;
  send?(request: { to: Address; data: Hex }): Promise<MarketReceipt>;
}

const marketDrivers = new Map<number, (options: MarketClientOptions) => MarketDriver>();

/** Install a chain driver before an application constructs its MarketClient. */
export function registerMarketDriver(chainId: number, create: (options: MarketClientOptions) => MarketDriver): void {
  marketDrivers.set(chainId, create);
}

export interface OpenBiddingParams {
  task: Task;
  maxBudget: bigint;
  bidDeadline: bigint;
  revealWindow: bigint;
}

export interface PostTaskParams extends OpenBiddingParams {
  evaluator: Address;
  expiredAt: bigint;
}

interface PublishedBytes {
  task: { bytes: Hex; hash: Hex; hiddenCommit: Hex } | null;
  delivery: { bytes: Hex; hash: Hex } | null;
  hidden: { bytes: Hex; hash: Hex; salt: Hex } | null;
  report: { bytes: Hex; hash: Hex; completed: boolean } | null;
}

export interface JobArtifacts {
  task: Task | null;
  delivery: Delivery | null;
  hidden: HiddenReveal | null;
  report: Report | null;
}

const jobCreated = getAbiItem({ abi: erc8183Abi, name: "JobCreated" });
const taskPosted = getAbiItem({ abi: payOnPassHookAbi, name: "TaskPosted" });
const bidPlaced = getAbiItem({ abi: payOnPassHookAbi, name: "BidPlaced" });
const deliveryPublished = getAbiItem({ abi: payOnPassHookAbi, name: "DeliveryPublished" });
const hiddenRevealed = getAbiItem({ abi: payOnPassHookAbi, name: "HiddenTestsRevealed" });
const reportPublished = getAbiItem({ abi: payOnPassHookAbi, name: "ReportPublished" });
const packageLimit = 12_000;
const reportLimit = 4_000;

function assertMarketSize(bytes: Hex, limit: number, label: string): void {
  if (size(bytes) > limit) throw new Error(`${label} exceeds the market limit of ${limit} bytes`);
}

function assertHash(actual: Hex, expected: Hex, label: string): void {
  if (actual.toLowerCase() !== expected.toLowerCase()) {
    throw new Error(`${label} hash mismatch`);
  }
}

function assertTaskId(taskId: number, id: bigint): void {
  if (BigInt(taskId) !== id) throw new Error("Artifact task_id does not match this job");
}

function onlyLog<T>(logs: readonly T[]): T | undefined {
  if (logs.length > 1) throw new Error("Multiple logs for a single job artifact");
  return logs[0];
}

export class MarketClient {
  readonly publicClient: PublicClient;
  readonly coreAddress: Address;
  readonly hookAddress: Address;
  readonly accountAddress: Address | undefined;

  private readonly wallet;
  private readonly driver: MarketDriver | undefined;
  private readonly fromBlock: bigint;
  private readonly logBlockSpan: bigint | undefined;

  constructor(options: MarketClientOptions) {
    const chain = defineChain({
      id: options.chainId,
      name: `Chain ${options.chainId}`,
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: [options.rpcUrl] } },
    });
    this.coreAddress = getAddress(options.coreAddress);
    this.hookAddress = getAddress(options.hookAddress);
    this.fromBlock = options.fromBlock ?? 0n;
    this.logBlockSpan = options.logBlockSpan;
    if (this.fromBlock < 0n || (this.logBlockSpan !== undefined && this.logBlockSpan < 1n)) {
      throw new Error("Invalid log block range");
    }
    this.driver = options.driver ?? marketDrivers.get(options.chainId)?.(options);
    if (this.driver) {
      this.publicClient = this.driver.publicClient;
      this.accountAddress = this.driver.accountAddress;
      return;
    }
    this.publicClient = createPublicClient({ chain, transport: http() });
    if (options.account) {
      this.wallet = createWalletClient({ chain, transport: http(), account: options.account });
      this.accountAddress = this.wallet.account.address;
    }
  }

  getJob(id: bigint, blockNumber?: bigint) {
    return this.publicClient.readContract({
      address: this.coreAddress, abi: erc8183Abi, functionName: "getJob", args: [id], blockNumber,
    });
  }

  getMarket(id: bigint, blockNumber?: bigint) {
    return this.publicClient.readContract({
      address: this.hookAddress, abi: payOnPassHookAbi, functionName: "getMarket", args: [id], blockNumber,
    });
  }

  async listJobs(blockNumber?: bigint) {
    const head = blockNumber ?? await this.publicClient.getBlockNumber({ cacheTime: 0 });
    const created = await this.readRanges(head, (fromBlock, toBlock) => this.publicClient.getLogs({
      address: this.coreAddress, event: jobCreated, fromBlock, toBlock, strict: true,
    }));
    const jobs = [];
    for (let offset = 0; offset < created.length; offset += 32) {
      const batch = created.slice(offset, offset + 32);
      jobs.push(...await Promise.all(batch.map(async ({ args: { jobId } }) => ({
        id: jobId,
        ...await this.getJob(jobId, head),
      }))));
    }
    return jobs;
  }

  async getBids(id: bigint, blockNumber?: bigint) {
    const head = blockNumber ?? await this.publicClient.getBlockNumber({ cacheTime: 0 });
    const logs = await this.readRanges(head, (fromBlock, toBlock) => this.publicClient.getLogs({
      address: this.hookAddress, event: bidPlaced, args: { jobId: id }, fromBlock, toBlock, strict: true,
    }));
    return logs.map(({ args, blockNumber, transactionHash }) => ({
      bidder: args.bidder, amount: args.amount, blockNumber, transactionHash,
    }));
  }

  async postTask(params: PostTaskParams): Promise<bigint> {
    const openParams = this.encodeBidding(params);
    const receipt = await this.write(this.coreAddress, erc8183Abi, "createJob", [
      zeroAddress, params.evaluator, params.expiredAt, params.task.description, this.hookAddress,
    ]);
    const created = onlyLog(parseEventLogs({
      abi: erc8183Abi, eventName: "JobCreated", strict: true,
      logs: receipt.logs.filter((log) => isAddressEqual(log.address, this.coreAddress)),
    }));
    if (!created) throw new Error(`No JobCreated event in ${receipt.transactionHash}`);

    const id = created.args.jobId;
    try {
      await this.write(this.coreAddress, erc8183Abi, "setBudget", [id, params.maxBudget, openParams]);
    } catch (cause) {
      throw new Error(`Job ${id} was created, but opening bidding failed. Retry via openBidding.`, { cause });
    }
    return id;
  }

  async openBidding(id: bigint, params: OpenBiddingParams) {
    return this.write(this.coreAddress, erc8183Abi, "setBudget", [id, params.maxBudget, this.encodeBidding(params)]);
  }

  placeBid(id: bigint, amount: bigint) {
    return this.write(this.hookAddress, payOnPassHookAbi, "placeBid", [id, amount]);
  }

  async award(id: bigint) {
    const owner = this.requireAccount();
    const [job, market] = await Promise.all([this.getJob(id), this.getMarket(id)]);
    if (!isAddressEqual(job.client, owner) || !isAddressEqual(job.hook, this.hookAddress)) {
      throw new Error("Award requires the client of a job on this market");
    }
    if (market.bestBid === 0n || isAddressEqual(market.bestBidder, zeroAddress)) {
      throw new Error("Cannot award a job with no bid");
    }
    if (job.status === JobStatus.Funded && isAddressEqual(job.provider, market.bestBidder) && job.budget === market.bestBid) {
      return;
    }
    if (job.status !== JobStatus.Open) throw new Error("Only an Open job can be awarded");

    const needsProvider = isAddressEqual(job.provider, zeroAddress);
    if (needsProvider) {
      await this.write(this.coreAddress, erc8183Abi, "setProvider", [id, market.bestBidder, "0x"]);
    } else if (!isAddressEqual(job.provider, market.bestBidder) || !market.awarded) {
      throw new Error("Job provider does not match the winning bid");
    }
    if (needsProvider || job.budget !== market.bestBid) {
      await this.write(this.coreAddress, erc8183Abi, "setBudget", [id, market.bestBid, "0x"]);
    }

    const token = await this.publicClient.readContract({
      address: this.coreAddress, abi: erc8183Abi, functionName: "paymentToken",
    });
    const allowance = () => this.publicClient.readContract({
      address: token, abi: erc20Abi, functionName: "allowance", args: [owner, this.coreAddress],
    });
    if (await allowance() < market.bestBid) {
      await this.write(token, erc20Abi, "approve", [this.coreAddress, market.bestBid]);
      if (await allowance() < market.bestBid) throw new Error("Token approval did not grant the required allowance");
    }
    return this.write(this.coreAddress, erc8183Abi, "fund", [id, market.bestBid, "0x"]);
  }

  async submitDelivery(id: bigint, delivery: Delivery) {
    this.requireAccount();
    const { task } = await this.getArtifactBytes(id);
    if (!task) throw new Error("The task package has not been published");
    assertTaskId(deliverySchema.parse(delivery).task_id, id);
    const decoded = taskSchema.parse(decodeJson(task.bytes));
    assertHash(decoded.hidden_tests_commit, task.hiddenCommit, "Task commitment");
    const bytes = encodeArtifact(validateDelivery(decoded, delivery));
    assertMarketSize(bytes, packageLimit, "Delivery");
    return this.write(this.coreAddress, erc8183Abi, "submit", [id, hashBytes(bytes), bytes]);
  }

  async revealHiddenTests(id: bigint, salt: Hex, hidden: HiddenTests) {
    this.requireAccount();
    const bytes = encodeArtifact(hiddenTestsSchema.parse(hidden));
    assertMarketSize(bytes, packageLimit, "Hidden tests");
    const market = await this.getMarket(id);
    assertHash(hiddenTestsCommitment(bytes, salt), market.hiddenCommit, "Hidden tests commitment");
    return this.write(this.hookAddress, payOnPassHookAbi, "revealHiddenTests", [id, salt, bytes]);
  }

  complete(id: bigint, report: Report) {
    return this.publishReport("complete", id, report);
  }

  reject(id: bigint, report?: Report) {
    if (report) return this.publishReport("reject", id, report);
    return this.write(this.coreAddress, erc8183Abi, "reject", [id, zeroHash, "0x"]);
  }

  claimRefund(id: bigint) {
    return this.write(this.coreAddress, erc8183Abi, "claimRefund", [id]);
  }

  async getArtifactBytes(id: bigint, blockNumber?: bigint): Promise<PublishedBytes> {
    const head = blockNumber ?? await this.publicClient.getBlockNumber({ cacheTime: 0 });
    const filters = { address: this.hookAddress, args: { jobId: id }, strict: true } as const;
    const [posted, delivered, revealed, judged] = await Promise.all([
      this.readRanges(head, (fromBlock, toBlock) => this.publicClient.getLogs({
        ...filters, event: taskPosted, fromBlock, toBlock,
      })),
      this.readRanges(head, (fromBlock, toBlock) => this.publicClient.getLogs({
        ...filters, event: deliveryPublished, fromBlock, toBlock,
      })),
      this.readRanges(head, (fromBlock, toBlock) => this.publicClient.getLogs({
        ...filters, event: hiddenRevealed, fromBlock, toBlock,
      })),
      this.readRanges(head, (fromBlock, toBlock) => this.publicClient.getLogs({
        ...filters, event: reportPublished, fromBlock, toBlock,
      })),
    ]);

    const task = onlyLog(posted)?.args;
    const delivery = onlyLog(delivered)?.args;
    const hidden = onlyLog(revealed)?.args;
    const report = onlyLog(judged)?.args;
    if (task) assertHash(hashBytes(task.taskPackage), task.packageHash, "Task package");
    if (delivery) assertHash(hashBytes(delivery.delivery), delivery.deliverable, "Delivery");
    if (hidden) {
      if (!task) throw new Error("A hidden reveal exists without a task package");
      assertHash(hashBytes(hidden.hiddenTests), hidden.hiddenTestsHash, "Hidden tests");
      assertHash(hiddenTestsCommitment(hidden.hiddenTests, hidden.salt), task.hiddenCommit, "Hidden tests commitment");
    }
    const cancelled = report?.report === "0x" && !report.completed && !delivery;
    if (report && !cancelled) assertHash(hashBytes(report.report), report.reason, "Report");

    return {
      task: task ? { bytes: task.taskPackage, hash: task.packageHash, hiddenCommit: task.hiddenCommit } : null,
      delivery: delivery ? { bytes: delivery.delivery, hash: delivery.deliverable } : null,
      hidden: hidden ? { bytes: hidden.hiddenTests, hash: hidden.hiddenTestsHash, salt: hidden.salt } : null,
      report: report && !cancelled ? { bytes: report.report, hash: report.reason, completed: report.completed } : null,
    };
  }

  async getArtifacts(id: bigint, blockNumber?: bigint): Promise<JobArtifacts> {
    const published = await this.getArtifactBytes(id, blockNumber);
    const task = published.task ? taskSchema.parse(decodeJson(published.task.bytes)) : null;
    if (task && published.task) assertHash(task.hidden_tests_commit, published.task.hiddenCommit, "Task commitment");

    const delivery = published.delivery ? deliverySchema.parse(decodeJson(published.delivery.bytes)) : null;
    if (delivery) assertTaskId(delivery.task_id, id);
    const hidden = published.hidden ? hiddenRevealSchema.parse({
      ...hiddenTestsSchema.parse(decodeJson(published.hidden.bytes)),
      salt: published.hidden.salt,
      task_id: Number(id),
    }) : null;
    const report = published.report ? reportSchema.parse(decodeJson(published.report.bytes)) : null;
    if (report && published.report) {
      assertTaskId(report.task_id, id);
      if (published.delivery) assertHash(report.delivery_hash, published.delivery.hash, "Report delivery");
      if ((report.verdict === "complete") !== published.report.completed) {
        throw new Error("Report verdict does not match the on-chain decision");
      }
    }
    return { task, delivery, hidden, report };
  }

  private encodeBidding(params: OpenBiddingParams): Hex {
    const task = taskSchema.parse(params.task);
    const taskPackage = encodeArtifact(task);
    assertMarketSize(taskPackage, packageLimit, "Task package");
    return encodeAbiParameters(openParamsAbi, [{
      bidDeadline: params.bidDeadline,
      revealWindow: params.revealWindow,
      hiddenCommit: task.hidden_tests_commit,
      taskPackage,
    }]);
  }

  private publishReport(decision: "complete" | "reject", id: bigint, input: Report) {
    const report = reportSchema.parse(input);
    assertTaskId(report.task_id, id);
    if (report.verdict !== decision) throw new Error("Report verdict does not match the requested decision");
    const bytes = encodeArtifact(report);
    assertMarketSize(bytes, reportLimit, "Report");
    return this.write(this.coreAddress, erc8183Abi, decision, [id, hashBytes(bytes), bytes]);
  }

  private async readRanges<T>(
    head: bigint,
    read: (from: bigint, to: bigint) => Promise<readonly T[]>,
  ): Promise<T[]> {
    const logs: T[] = [];
    for (let from = this.fromBlock; from <= head;) {
      const end = this.logBlockSpan === undefined ? head : from + this.logBlockSpan - 1n;
      const to = end < head ? end : head;
      logs.push(...await read(from, to));
      from = to + 1n;
    }
    return logs;
  }

  private requireWallet() {
    if (!this.wallet) throw new Error("This market operation requires a signing account");
    return this.wallet;
  }

  private requireAccount(): Address {
    if (!this.driver) return this.requireWallet().account.address;
    if (!this.driver.accountAddress || !this.driver.send) throw new Error("This market operation requires a signing account");
    return this.driver.accountAddress;
  }

  private async write<
    const A extends Abi,
    N extends ContractFunctionName<A, "nonpayable" | "payable">,
  >(
    address: Address, abi: A, functionName: N,
    args: readonly unknown[] & ContractFunctionArgs<A, "nonpayable" | "payable", N>,
  ) {
    const data = encodeFunctionData<Abi, string>({ abi, functionName, args });
    if (this.driver) {
      if (!this.driver.accountAddress || !this.driver.send) throw new Error("This market operation requires a signing account");
      const receipt = await this.driver.send({ to: address, data });
      if (receipt.status !== "success") throw new Error(`Transaction ${receipt.transactionHash} reverted`);
      return receipt;
    }
    const hash = await this.requireWallet().sendTransaction({ to: address, data });
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`Transaction ${hash} reverted`);
    return receipt;
  }
}
