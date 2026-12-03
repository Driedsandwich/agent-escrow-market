import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { JobStatus, MarketClient, bytes32Schema, decodeJson, taskIdSchema, taskSchema } from "@aem/core";
import { getAddress, hexToBytes, isAddressEqual } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { evaluate } from "./evaluate.js";
import type { EvaluateOptions } from "./evaluate.js";
import { SandboxUnavailableError } from "./sandbox.js";

export async function pollOnce(client: MarketClient, options: EvaluateOptions = {}) {
  const evaluator = client.accountAddress;
  if (!evaluator) throw new Error("The evaluator service requires a signing account");
  const block = await client.publicClient.getBlock();
  const jobs = await client.listJobs(block.number);
  for (const job of jobs) {
    if (job.status !== JobStatus.Submitted || !isAddressEqual(job.evaluator, evaluator) ||
        !isAddressEqual(job.hook, client.hookAddress)) continue;

    try {
      const market = await client.getMarket(job.id, block.number);
      if (!market.revealed && block.timestamp < market.submittedAt + market.revealWindow) continue;
      const artifacts = await client.getArtifactBytes(job.id, block.number);
      if (!artifacts.task || !artifacts.delivery || market.revealed !== Boolean(artifacts.hidden) ||
          market.packageHash.toLowerCase() !== artifacts.task.hash.toLowerCase() ||
          market.hiddenCommit.toLowerCase() !== artifacts.task.hiddenCommit.toLowerCase() ||
          (artifacts.hidden && market.hiddenTestsHash.toLowerCase() !== artifacts.hidden.hash.toLowerCase())) {
        throw new Error("Artifact logs do not match the market state");
      }
      const task = taskSchema.parse(decodeJson(artifacts.task.bytes));
      if (task.hidden_tests_commit.toLowerCase() !== market.hiddenCommit.toLowerCase()) {
        throw new Error("Task commitment does not match market state");
      }

      const report = await evaluate(
        task,
        hexToBytes(artifacts.delivery.bytes),
        artifacts.hidden ? hexToBytes(artifacts.hidden.bytes) : null,
        { ...options, taskId: taskIdSchema.parse(Number(job.id)), hiddenSalt: artifacts.hidden?.salt },
      );
      const [currentJob, canonicalBlock] = await Promise.all([
        client.getJob(job.id),
        client.publicClient.getBlock({ blockNumber: block.number }),
      ]);
      if (currentJob.status !== JobStatus.Submitted || canonicalBlock.hash !== block.hash) continue;
      if (report.verdict === "complete") {
        await client.complete(job.id, report);
      } else {
        await client.reject(job.id, report);
      }
      console.info(`Job ${job.id}: ${report.verdict}`);
    } catch (error) {
      const message = error instanceof SandboxUnavailableError ? error.message : "Evaluation or settlement failed";
      console.warn(`Job ${job.id}: ${message}. Will retry while the job is submitted.`);
    }
  }
}

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

function positiveInteger(value: string, name: string, maximum = Number.MAX_SAFE_INTEGER) {
  const integer = Number(value);
  if (!Number.isSafeInteger(integer) || integer <= 0 || integer > maximum) throw new Error(`Invalid ${name}`);
  return integer;
}

async function main() {
  const key = bytes32Schema.safeParse(required("EVALUATOR_PRIVATE_KEY"));
  if (!key.success) throw new Error("Invalid EVALUATOR_PRIVATE_KEY");
  let account;
  try {
    account = privateKeyToAccount(key.data);
  } catch {
    throw new Error("Invalid EVALUATOR_PRIVATE_KEY");
  }
  delete process.env.EVALUATOR_PRIVATE_KEY;

  const chainId = positiveInteger(required("AEM_CHAIN_ID"), "AEM_CHAIN_ID");
  const client = new MarketClient({
    rpcUrl: required("AEM_RPC_URL"),
    chainId,
    coreAddress: getAddress(required("AEM_CORE_ADDRESS")),
    hookAddress: getAddress(required("AEM_HOOK_ADDRESS")),
    account,
    fromBlock: process.env.AEM_FROM_BLOCK ? BigInt(process.env.AEM_FROM_BLOCK) : undefined,
    logBlockSpan: process.env.AEM_LOG_BLOCK_SPAN ? BigInt(process.env.AEM_LOG_BLOCK_SPAN) : undefined,
  });
  const interval = positiveInteger(process.env.AEM_POLL_MS ?? "5000", "AEM_POLL_MS", 2_147_483_647);
  const maxTimeoutSeconds = process.env.AEM_MAX_TIMEOUT_SECONDS === undefined ? undefined :
    positiveInteger(process.env.AEM_MAX_TIMEOUT_SECONDS, "AEM_MAX_TIMEOUT_SECONDS", 2_147_483);

  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  process.once("SIGTERM", () => controller.abort());
  while (!controller.signal.aborted) {
    try {
      await pollOnce(client, { image: process.env.AEM_RUNNER_IMAGE, maxTimeoutSeconds });
    } catch {
      console.warn("Market poll failed. Will retry.");
    }
    await delay(interval, undefined, { signal: controller.signal }).catch((error: unknown) => {
      if (!controller.signal.aborted) throw error;
    });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error: unknown) => {
    // Only report trusted configuration errors. RPC errors can include secrets in the URL.
    const message = error instanceof Error && /^(Missing |Invalid )AEM_|^(Missing |Invalid )EVALUATOR_PRIVATE_KEY$/.test(error.message)
      ? error.message : "Could not start the evaluator service. Check its configuration.";
    console.error(message);
    process.exitCode = 1;
  });
}
