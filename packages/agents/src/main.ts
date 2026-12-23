import { appendFile, mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { JobStatus, judgingSeconds, marketClientFromEnv, prepareTask, taskIdSchema } from "@aem/core";
import type { MarketClient } from "@aem/core";
import { formatUnits, getAddress, isAddress, isAddressEqual } from "viem";
import { commandSolver, shortcutSolver } from "./solvers.js";
import type { Solver } from "./solvers.js";

class AgentError extends Error {}

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new AgentError(`Missing ${name}`);
  return value;
}

function positiveInteger(name: string, defaultValue?: number) {
  const value = Number(defaultValue === undefined ? required(name) : process.env[name] ?? defaultValue);
  if (!Number.isSafeInteger(value) || value <= 0) throw new AgentError(`Invalid ${name}`);
  return value;
}

function tokenAmount(name: string) {
  const value = required(name);
  if (!/^\d{1,78}$/.test(value) || BigInt(value) <= 0n || BigInt(value) >= 2n ** 256n) {
    throw new AgentError(`Invalid ${name}`);
  }
  return BigInt(value);
}

function fileJson(path: string): Promise<unknown> {
  return readFile(path, "utf8").then((data) => JSON.parse(data));
}

async function logger(name: string) {
  if (!/^[\w-]+$/.test(name)) throw new AgentError("Invalid AEM_AGENT_NAME");
  const path = process.env.AEM_LOG_FILE || join(homedir(), ".local", "state", "aem", "agents", `${name}.jsonl`);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  return async (event: string, message: string, fields: Record<string, unknown> = {}) => {
    const line = message.replace(/[\u0000-\u001f\u007f]/gu, " ").slice(0, 240);
    const record = JSON.stringify({ time: new Date().toISOString(), agent: name, event, ...fields, message: line },
      (_key, value) => typeof value === "bigint" ? value.toString() : value);
    await appendFile(path, record + "\n", { mode: 0o600 });
    console.log(`[${name}] ${line}`);
  };
}

function amountFormatter() {
  const decimals = Number(process.env.AEM_TOKEN_DECIMALS ?? "0");
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) throw new AgentError("Invalid AEM_TOKEN_DECIMALS");
  const symbol = process.env.AEM_TOKEN_SYMBOL || "units";
  return (value: bigint) => `${formatUnits(value, decimals)} ${symbol}`;
}

interface Agent {
  client: MarketClient;
  log: Awaited<ReturnType<typeof logger>>;
  amount: ReturnType<typeof amountFormatter>;
  signal: AbortSignal;
  pollMs: number;
}

async function poll(agent: Agent, step: () => Promise<boolean>) {
  let failed = false;
  while (!agent.signal.aborted) {
    try {
      if (await step()) return;
      failed = false;
    } catch (error) {
      if (error instanceof AgentError) throw error;
      if (!failed) await agent.log("retry", "Market poll failed. Retrying.");
      failed = true;
    }
    await delay(agent.pollMs, undefined, { signal: agent.signal }).catch((error: unknown) => {
      if (!agent.signal.aborted) throw error;
    });
  }
}

async function requester(agent: Agent) {
  const { client, log, amount } = agent;
  const taskPath = required("AEM_TASK_PATH");
  const hiddenPath = required("AEM_HIDDEN_TESTS_PATH");
  const evaluator = required("AEM_EVALUATOR_ADDRESS");
  if (!isAddress(evaluator)) throw new AgentError("Invalid AEM_EVALUATOR_ADDRESS");
  const maxBudget = tokenAmount("AEM_MAX_BUDGET");
  const bidDuration = BigInt(positiveInteger("AEM_BID_SECONDS", 30));
  const revealWindow = BigInt(positiveInteger("AEM_REVEAL_SECONDS", 30));
  const deliveryDuration = BigInt(positiveInteger("AEM_DELIVERY_SECONDS", 90));
  const [taskInput, hiddenInput] = await Promise.all([fileJson(taskPath), fileJson(hiddenPath)]).catch(() => {
    throw new AgentError("Could not read the task and hidden-tests JSON files");
  });
  if (!hiddenInput || typeof hiddenInput !== "object" || !("schema" in hiddenInput) || !("files" in hiddenInput)) {
    throw new AgentError("Invalid hidden-tests document");
  }
  let prepared;
  try {
    prepared = prepareTask(taskInput, { schema: hiddenInput.schema, files: hiddenInput.files });
  } catch {
    throw new AgentError("Invalid task or hidden-tests package");
  }
  const { task, salt, hidden } = prepared;
  const { timestamp } = await client.publicClient.getBlock();
  const bidDeadline = timestamp + bidDuration;
  const judging = judgingSeconds(task);
  const expiredAt = bidDeadline + deliveryDuration + revealWindow + judging;
  const id = await client.postTask({
    task, evaluator: getAddress(evaluator), maxBudget, bidDeadline, revealWindow, expiredAt,
  });
  await log("posted", `Job ${id} posted: ${task.title} (max ${amount(maxBudget)})`, { job_id: id, title: task.title, max_budget: maxBudget });

  let awardLogged = false;
  let deliveryLogged = false;
  await poll(agent, async () => {
    const block = await client.publicClient.getBlock();
    const [job, market] = await Promise.all([client.getJob(id, block.number), client.getMarket(id, block.number)]);
    const fields = { job_id: id };
    if (job.status === JobStatus.Open && block.timestamp >= market.bidDeadline) {
      if (!market.bestBid || block.timestamp + market.revealWindow + judging >= job.expiredAt) {
        await client.reject(id);
        await log("cancelled", `Job ${id} cancelled (no bid or delivery window elapsed)`, fields);
        return true;
      }
      await client.award(id);
    }
    if (!awardLogged && (job.status === JobStatus.Funded || job.status === JobStatus.Submitted)) {
      await log("awarded", `Job ${id} awarded at ${amount(job.budget)}`, { ...fields, winner: job.provider, amount: job.budget });
      awardLogged = true;
    }
    if (job.status === JobStatus.Submitted) {
      if (!deliveryLogged) {
        await log("delivery_received", `Job ${id} delivery received`, fields);
        deliveryLogged = true;
      }
      if (!market.revealed && block.timestamp < market.submittedAt + market.revealWindow) {
        await client.revealHiddenTests(id, salt, hidden);
        await log("revealed", `Job ${id} hidden tests revealed`, fields);
      }
    }
    if ((job.status === JobStatus.Funded || job.status === JobStatus.Submitted) && block.timestamp >= job.expiredAt) {
      await client.claimRefund(id);
    }
    if (job.status >= JobStatus.Completed) {
      const { report } = await client.getArtifacts(id, block.number);
      const counts = report ? ` (visible ${report.visible.passed}/${report.visible.total}, hidden ${report.hidden.passed}/${report.hidden.total})` : "";
      await log("settled", `Job ${id} ${JobStatus[job.status]!.toLowerCase()}${counts}`, { ...fields, status: JobStatus[job.status], report });
      return true;
    }
    return false;
  });
}

function workerBid() {
  const strategy = process.env.AEM_BID_STRATEGY || "fixed";
  if (strategy === "fixed") {
    const price = tokenAmount("AEM_BID_AMOUNT");
    return () => price;
  }
  if (strategy === "fraction") {
    const bps = positiveInteger("AEM_BID_BPS");
    if (bps > 10_000) throw new AgentError("AEM_BID_BPS cannot exceed 10000");
    return (maxBudget: bigint) => maxBudget * BigInt(bps) / 10_000n;
  }
  throw new AgentError("AEM_BID_STRATEGY must be fixed or fraction");
}

function workerSolver(): Solver {
  const mode = process.env.AEM_SOLVER_MODE || "command";
  if (mode === "command") return commandSolver(required("AEM_SOLVER_CMD"));
  if (mode === "shortcut") return shortcutSolver;
  throw new AgentError("AEM_SOLVER_MODE must be command or shortcut");
}

async function worker(agent: Agent) {
  const { client, log, amount } = agent;
  const signer = client.accountAddress!;
  const bid = workerBid();
  const solve = workerSolver();
  const title = process.env.AEM_JOB_TITLE;
  const waitForBid = process.env.AEM_WAIT_FOR_BID === "1";
  const solutions = new Map<bigint, string>();
  const failures = new Set<bigint>();
  await log("watching", title ? `Watching for ${title}` : "Watching for market jobs");

  await poll(agent, async () => {
    const block = await client.publicClient.getBlock();
    for (const job of await client.listJobs(block.number)) {
      if (!isAddressEqual(job.hook, client.hookAddress)) continue;
      if (job.status >= JobStatus.Submitted) {
        solutions.delete(job.id);
        failures.delete(job.id);
      }
      const canBid = job.status === JobStatus.Open && !isAddressEqual(job.client, signer) && !isAddressEqual(job.evaluator, signer);
      const canDeliver = job.status === JobStatus.Funded && isAddressEqual(job.provider, signer);
      if (!canBid && !canDeliver) continue;
      try {
        const market = await client.getMarket(job.id, block.number);
        if (!market.opened) continue;
        const price = bid(market.maxBudget);
        if (canBid && (market.awarded || block.timestamp >= market.bidDeadline || price <= 0n ||
            price > market.maxBudget || (market.bestBid ? price >= market.bestBid : waitForBid))) continue;

        const { task } = await client.getArtifacts(job.id, block.number);
        if (!task || (title && title !== task.title)) continue;
        // Publishing a delivery that the evaluator has no time to judge would give the work away.
        const lastDelivery = job.expiredAt - market.revealWindow - judgingSeconds(task);
        if (canDeliver && block.timestamp >= lastDelivery) continue;
        const fields = { job_id: job.id, title: task.title };
        if (canBid) {
          await client.placeBid(job.id, price);
          await log("bid", `Job ${job.id} bid ${amount(price)}`, { ...fields, amount: price });
        } else {
          if (!solutions.has(job.id)) {
            if (!failures.has(job.id)) await log("solving", `Job ${job.id} won. Solving ${task.title}`, fields);
            solutions.set(job.id, await solve(task));
          }
          if ((await client.publicClient.getBlock()).timestamp >= lastDelivery) continue;
          await client.submitDelivery(job.id, {
            schema: "aem.delivery/0", task_id: taskIdSchema.parse(Number(job.id)),
            files: { [task.entrypoint]: solutions.get(job.id)! },
          });
          await log("delivered", `Job ${job.id} delivery submitted`, fields);
          solutions.delete(job.id);
        }
        failures.delete(job.id);
      } catch {
        if (!failures.has(job.id)) {
          await log("job_retry", `Job ${job.id} action failed. Retrying while eligible`, { job_id: job.id });
          failures.add(job.id);
        }
      }
    }
    return false;
  });
}

async function main() {
  const role = process.argv[2];
  if (role !== "requester" && role !== "worker") throw new AgentError("Usage: node dist/main.js requester|worker");
  let client;
  try {
    client = marketClientFromEnv();
  } catch (error) {
    if (error instanceof Error && /^(Missing or invalid AEM_|Invalid AEM_)/.test(error.message)) {
      throw new AgentError(error.message);
    }
    throw error;
  }
  delete process.env.AEM_AGENT_PRIVATE_KEY;
  if (!client.accountAddress) throw new AgentError("Missing AEM_AGENT_PRIVATE_KEY");
  const pollMs = positiveInteger("AEM_POLL_MS", 1000);
  if (pollMs > 2_147_483_647) throw new AgentError("Invalid AEM_POLL_MS");
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  process.once("SIGTERM", () => controller.abort());
  const agent = {
    client, log: await logger(process.env.AEM_AGENT_NAME || role), amount: amountFormatter(),
    signal: controller.signal, pollMs,
  };
  await (role === "requester" ? requester(agent) : worker(agent));
}

main().catch((error: unknown) => {
  const message = error instanceof AgentError ? error.message : "Agent stopped. Check market configuration and logs.";
  console.error(message);
  process.exitCode = 1;
});
