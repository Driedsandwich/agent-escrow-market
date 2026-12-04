import assert from "node:assert/strict";
import { JobStatus, erc20Abi, erc8183Abi, marketClientFromEnv } from "@aem/core";
import { createWalletClient, formatUnits, getAbiItem, getAddress, http, parseAbi } from "viem";
import type { Address } from "viem";

const unit = 1_000_000n;
const market = marketClientFromEnv();
const rpc = market.publicClient;
const [mode, requesterInput, workerAInput, workerBInput] = process.argv.slice(2);
const requester = getAddress(requesterInput ?? "");
const token = await rpc.readContract({
  address: market.coreAddress, abi: erc8183Abi, functionName: "paymentToken",
});

async function balance(address: Address) {
  return rpc.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [address] });
}

if (mode === "mint") {
  const wallet = createWalletClient({ transport: http(process.env.AEM_RPC_URL), account: requester });
  const hash = await wallet.writeContract({
    address: token, abi: parseAbi(["function mint(address to, uint256 amount)"]),
    functionName: "mint", args: [requester, 100n * unit], chain: rpc.chain ?? null,
  });
  assert.equal((await rpc.waitForTransactionReceipt({ hash })).status, "success", "Mint failed");
  assert.equal(await balance(requester), 100n * unit, "Requester must start with 100 tUSD");
  console.log("Minted 100 tUSD to requester.");
} else {
  assert.equal(mode, "verify");
  const workerA = getAddress(workerAInput ?? "");
  const workerB = getAddress(workerBInput ?? "");
  const jobs = await market.listJobs();
  assert.equal(jobs.length, 2, "Expected exactly two jobs");
  const rows: string[][] = [];
  const expected = [
    {
      title: "Normalize dates", winner: workerB, worker: "worker-b", status: JobStatus.Rejected, verdict: "reject",
      budget: 50n, amount: 35n, hidden: 1, bids: [[workerA, 42n * unit], [workerB, 35n * unit]], direction: "refunded to requester",
    },
    {
      title: "Parse durations", winner: workerA, worker: "worker-a", status: JobStatus.Completed, verdict: "complete",
      budget: 30n, amount: 28n, hidden: 6, bids: [[workerA, 28n * unit]], direction: "paid to worker-a",
    },
  ] as const;
  for (const [index, scenario] of expected.entries()) {
    const job = jobs[index]!;
    const label = `Job ${index + 1}`;
    const [{ report, task, delivery, hidden }, bids, opening] = await Promise.all([
      market.getArtifacts(job.id), market.getBids(job.id), market.getMarket(job.id),
    ]);
    assert.equal(task?.title, scenario.title, `${label} title`);
    assert.equal(opening.maxBudget, scenario.budget * unit, `${label} advertised budget`);
    assert.equal(job.status, scenario.status, `${label} status`);
    assert.equal(job.provider, scenario.winner, `${label} winner`);
    assert.equal(job.client, requester, `${label} requester`);
    assert.equal(job.budget, scenario.amount * unit, `${label} escrow budget`);
    assert.deepEqual(bids.map(({ bidder, amount }) => [bidder, amount]), scenario.bids, `${label} bids`);
    assert.ok(delivery && hidden && report, `${label} needs delivery, reveal, and report`);
    assert.equal(report.delivery_valid, true, `${label} delivery validation`);
    assert.equal(report.verdict, scenario.verdict, `${label} report verdict`);
    assert.deepEqual(report.visible, { passed: 8, total: 8 }, `${label} visible tests`);
    assert.deepEqual(report.hidden, { revealed: true, passed: scenario.hidden, total: 6 }, `${label} hidden tests`);

    const filter = { address: market.coreAddress, args: { jobId: job.id }, fromBlock: 0n, strict: true } as const;
    const [funded, refunds, payments] = await Promise.all([
      rpc.getLogs({ ...filter, event: getAbiItem({ abi: erc8183Abi, name: "JobFunded" }) }),
      rpc.getLogs({ ...filter, event: getAbiItem({ abi: erc8183Abi, name: "Refunded" }) }),
      rpc.getLogs({ ...filter, event: getAbiItem({ abi: erc8183Abi, name: "PaymentReleased" }) }),
    ]);
    assert.deepEqual(funded.map(({ args }) => [args.client, args.amount]), [[requester, scenario.amount * unit]], `${label} funding event`);
    assert.deepEqual(refunds.map(({ args }) => [args.client, args.amount]),
      scenario.verdict === "reject" ? [[requester, scenario.amount * unit]] : [], `${label} refund events`);
    assert.deepEqual(payments.map(({ args }) => [args.provider, args.amount]),
      scenario.verdict === "complete" ? [[scenario.winner, scenario.amount * unit]] : [], `${label} payment events`);
    rows.push([
      `${index + 1}. ${scenario.title}`, scenario.worker, JobStatus[job.status]!,
      `${report.visible.passed}/${report.visible.total}`, `${report.hidden.passed}/${report.hidden.total}`,
      `${formatUnits(scenario.amount * unit, 6)} tUSD ${scenario.direction}`,
    ]);
  }
  assert.deepEqual(await Promise.all([balance(requester), balance(workerA), balance(workerB), balance(market.coreAddress)]),
    [72n * unit, 28n * unit, 0n, 0n], "Final requester, worker-a, worker-b, and escrow balances");

  const header = ["Job", "Winner", "Verdict", "Visible", "Hidden", "Money moved"];
  const widths = header.map((label, i) => Math.max(label.length, ...rows.map((row) => row[i]!.length)));
  const print = (row: string[]) => console.log(row.map((cell, i) => cell.padEnd(widths[i]!)).join("  ").trimEnd());
  console.log();
  print(header);
  print(widths.map((width) => "-".repeat(width)));
  rows.forEach(print);
}
