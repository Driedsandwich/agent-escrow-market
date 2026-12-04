import { JobStatus, deliverySchema, hiddenRevealSchema, reportSchema, taskSchema } from "@aem/core";
import { formatUnits, isAddress } from "viem";
import type { Address } from "viem";
import { z } from "zod";

const address = z.custom<Address>(
  (value) => typeof value === "string" && isAddress(value, { strict: false }),
  "Expected an EVM address",
);
const uint = z.string().regex(/^(0|[1-9]\d*)$/);
const httpUrl = z.string().url().regex(/^https?:\/\//);
const chainId = z.number().int().positive().safe();
const sharedConfig = { snapshot: z.string().min(1).default("./snapshot.json") };

const configSchema = z.discriminatedUnion("mode", [
  z.object({ ...sharedConfig, mode: z.literal("replay") }),
  z.object({
    ...sharedConfig,
    mode: z.literal("live"),
    rpcUrl: httpUrl,
    chainId,
    coreAddress: address,
    hookAddress: address,
    fromBlock: uint.optional(),
    logBlockSpan: uint.refine((value) => value !== "0").optional(),
    ensRpcUrl: httpUrl.optional(),
  }),
]);

const jobSchema = z.object({
  id: uint,
  status: z.nativeEnum(JobStatus),
  title: z.string().min(1),
  budget: uint,
  requester: address,
  evaluator: address,
  winner: address.nullable(),
  bidding: z.enum(["unopened", "open", "closed"]),
  bids: z.array(z.object({ bidder: address, amount: uint })),
  funded: z.boolean(),
  delivered: z.boolean(),
  hiddenRevealed: z.boolean(),
  testing: z.boolean(),
  settlement: z.object({
    kind: z.enum(["paid", "refunded"]),
    amount: uint,
    recipient: address,
  }).nullable(),
  artifacts: z.object({
    task: taskSchema.nullable(),
    delivery: deliverySchema.nullable(),
    hidden: hiddenRevealSchema.nullable(),
    report: reportSchema.nullable(),
  }),
  artifactsUnavailable: z.boolean().optional(),
}).refine((job) =>
  (!job.settlement || job.funded) &&
  (job.status === JobStatus.Completed ? job.settlement?.kind === "paid" : job.settlement?.kind !== "paid") &&
  (job.settlement?.kind !== "refunded" || job.status === JobStatus.Rejected || job.status === JobStatus.Expired) &&
  (!job.artifacts.report || (job.artifacts.report.verdict === "complete") === (job.status === JobStatus.Completed)) &&
  [job.artifacts.delivery, job.artifacts.hidden, job.artifacts.report].every(
    (artifact) => artifact === null || String(artifact.task_id) === job.id,
  ),
"Job status, settlement, or artifacts are inconsistent");

const snapshotSchema = z.object({
  version: z.literal(1),
  chainId,
  token: z.object({
    symbol: z.string().min(1),
    decimals: z.number().int().min(0).max(255),
  }),
  names: z.record(address, z.string().min(1)),
  jobs: z.array(jobSchema).refine((jobs) => new Set(jobs.map(({ id }) => id)).size === jobs.length, "Duplicate job ID"),
});

export type BoardConfig = z.infer<typeof configSchema>;
export type LiveConfig = Extract<BoardConfig, { mode: "live" }>;
export type Snapshot = z.infer<typeof snapshotSchema>;
export type Job = Snapshot["jobs"][number];
type TimelineState = "done" | "current" | "pending" | "skipped";

export function parseConfig(input: unknown): BoardConfig {
  return configSchema.parse(input);
}

export function parseSnapshot(input: unknown): Snapshot {
  const snapshot = snapshotSchema.parse(input);
  snapshot.names = Object.fromEntries(
    Object.entries(snapshot.names).map(([key, name]) => [key.toLowerCase(), name]),
  );
  snapshot.jobs.sort((a, b) => BigInt(a.id) < BigInt(b.id) ? 1 : -1);
  return snapshot;
}

export function agentName(snapshot: Snapshot, address: Address): string {
  return snapshot.names[address.toLowerCase() as Address] ?? `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function amountText(snapshot: Snapshot, amount: string): string {
  return `${formatUnits(BigInt(amount), snapshot.token.decimals)} ${snapshot.token.symbol}`;
}

export function testCounts(job: Job): { visible: string; hidden: string } {
  const report = job.artifacts.report;
  return {
    visible: report ? `${report.visible.passed}/${report.visible.total}`
      : job.artifactsUnavailable ? "Unavailable" : "Awaiting results",
    hidden: report?.hidden.revealed
      ? `${report.hidden.passed}/${report.hidden.total}`
      : job.hiddenRevealed
        ? job.artifactsUnavailable ? "Revealed · results unavailable" : "Revealed · awaiting results"
        : "Not revealed",
  };
}

export function verdict(snapshot: Snapshot, job: Job) {
  const closed = job.status >= JobStatus.Completed;
  const report = job.artifacts.report;
  const signer = job.settlement && job.status !== JobStatus.Expired
    ? agentName(snapshot, job.evaluator)
    : null;
  const settlement = job.settlement;
  if (settlement) {
    const amount = amountText(snapshot, settlement.amount);
    const paid = settlement.kind === "paid";
    return {
      label: paid ? (report ? "Passed" : "Paid") : job.status === JobStatus.Expired ? "Expired" : "Rejected",
      status: paid ? "Paid" : "Refunded",
      amount: `${amount} ${settlement.kind}`,
      recipient: agentName(snapshot, settlement.recipient),
      signer,
    };
  }
  return {
    label: closed ? "Cancelled" : "Pending",
    status: closed ? "Cancelled" : activeStep(job),
    amount: closed ? "No funds escrowed" : job.funded ? "Funds held in escrow" : "Awaiting escrow",
    recipient: null,
    signer,
  };
}

function activeStep(job: Job) {
  if (job.testing) return "Testing";
  if (job.delivered) return "Delivered";
  if (job.funded) return "Building";
  return "Bidding";
}

export function timeline(job: Job): { label: string; state: TimelineState }[] {
  const closed = job.status >= JobStatus.Completed;
  const active = activeStep(job);
  const stage = (label: string, reached: boolean): TimelineState => {
    if (!closed && active === label) return "current";
    if (reached) return "done";
    return closed ? "skipped" : "pending";
  };
  return [
    { label: "Bidding", state: stage("Bidding", job.bidding !== "unopened") },
    { label: "Building", state: stage("Building", job.funded) },
    { label: "Delivered", state: stage("Delivered", job.delivered) },
    { label: "Testing", state: stage("Testing", job.testing) },
    {
      label: job.settlement?.kind === "paid" ? "Paid"
        : job.settlement?.kind === "refunded" ? "Refunded"
        : closed ? "Cancelled" : "Settlement",
      state: closed ? "done" : "pending",
    },
  ];
}
