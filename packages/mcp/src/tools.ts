import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { JobStatus, bytes32Schema, hiddenTestsSchema, judgingSeconds, prepareTask, taskDraftSchema, taskIdSchema } from "@aem/core";
import type { MarketClient } from "@aem/core";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { getAddress, isAddress, isAddressEqual } from "viem";
import { z } from "zod";

type ToolClient = Pick<MarketClient,
  "accountAddress" | "hookAddress" | "publicClient" | "listJobs" | "getJob" | "getMarket" |
  "getBids" | "getArtifacts" | "postTask" | "placeBid" | "award" | "submitDelivery" |
  "revealHiddenTests" | "claimRefund">;

const uint256 = z.string().regex(/^\d{1,78}$/).refine((value) => BigInt(value) < 2n ** 256n);
const jobId = { job_id: z.union([uint256, taskIdSchema]).describe("On-chain job ID, preferably a decimal string.") };
const tokenAmount = uint256.refine((value) => BigInt(value) > 0n)
  .describe("Positive integer string in the token's smallest units. For tUSD, 1000000 is 1 tUSD.");
const duration = z.number().int().positive().safe();
const revealRecord = z.object({ salt: bytes32Schema, hidden_tests: hiddenTestsSchema }).strict();
const hiddenInput = hiddenTestsSchema.extend({ salt: bytes32Schema.optional(), task_id: taskIdSchema.optional() });
const readOnly = "Server is read-only. Set AEM_AGENT_PRIVATE_KEY to enable write tools.";

const rules = [
  "Post a task with visible tests, a maximum budget, an evaluator, a bid deadline, and a salted commitment to the hidden tests.",
  "Bids are public and must strictly improve the best price before the bid deadline. An earlier bid wins a tie.",
  "The requester awards and funds the lowest bid after bidding closes. The winner submits only the task's entrypoint file.",
  "The requester reveals the committed tests after delivery and before the reveal deadline.",
  "The evaluator releases escrow to the winner only if the delivery passes all applicable tests. A rejection refunds the requester.",
  "If the reveal is missed, the evaluator uses visible tests only. Anyone can claim an expired escrow refund for the requester.",
  "Token amounts are in smallest units. Deadlines are Unix seconds measured by chain blocks.",
].join("\n");

function plain(text: string, isError = false): CallToolResult {
  return { content: [{ type: "text", text }], ...(isError ? { isError } : {}) };
}

function json(value: object): CallToolResult {
  const text = JSON.stringify(value, (_key, item) => typeof item === "bigint" ? item.toString() : item, 2);
  return { ...plain(text), structuredContent: JSON.parse(text) };
}

function summary(id: bigint, job: Awaited<ReturnType<MarketClient["getJob"]>>, market: Awaited<ReturnType<MarketClient["getMarket"]>>) {
  return {
    job_id: id, status: JobStatus[job.status], description: job.description,
    requester: job.client, provider: job.provider, evaluator: job.evaluator,
    budget: job.budget, max_budget: market.maxBudget,
    best_bid: market.bestBid ? { bidder: market.bestBidder, amount: market.bestBid } : null,
    bidding_opened: market.opened, awarded: market.awarded,
    bid_deadline: market.opened ? market.bidDeadline : null, reveal_window_seconds: market.revealWindow,
    reveal_deadline: market.submittedAt ? market.submittedAt + market.revealWindow : null,
    expires_at: job.expiredAt,
  };
}

class ToolError extends Error {}

export function createToolHandlers(client: ToolClient, stateDir: string) {
  // Serial writes keep a multi-transaction award and other tool calls from racing the same signer.
  let pending: Promise<unknown> = Promise.resolve();
  function write(action: () => Promise<CallToolResult>) {
    if (!client.accountAddress) return Promise.resolve(plain(readOnly, true));
    const next = pending.then(action);
    pending = next.catch(() => undefined);
    return next;
  }

  function revealPath(commitment: string) {
    return join(stateDir, `${bytes32Schema.parse(commitment).toLowerCase()}.json`);
  }

  return {
    list_tasks: {
      description: "List this market's jobs with status, token budgets, lowest bid, and chain deadlines.",
      schema: {},
      async handler() {
        const { number } = await client.publicClient.getBlock();
        const jobs = (await client.listJobs(number)).filter((job) => isAddressEqual(job.hook, client.hookAddress));
        const tasks = [];
        for (const job of jobs) {
          tasks.push(summary(job.id, job, await client.getMarket(job.id, number)));
        }
        return json({ tasks });
      },
    },
    get_task: {
      description: "Read one market job, all bids, and any published task package, delivery, hidden-test reveal, and evaluator report.",
      schema: jobId,
      async handler({ job_id }: z.infer<z.ZodObject<typeof jobId>>) {
        const id = BigInt(job_id);
        const { number } = await client.publicClient.getBlock();
        const job = await client.getJob(id, number);
        if (!isAddressEqual(job.hook, client.hookAddress)) throw new ToolError("This job uses a different market hook.");
        const [market, artifacts, bids] = await Promise.all([
          client.getMarket(id, number), client.getArtifacts(id, number), client.getBids(id, number),
        ]);
        return json({ ...summary(id, job, market), bids, ...artifacts });
      },
    },
    post_task: {
      description: "Post a task and open bidding. Keep the returned salt and hidden_tests private until after delivery. The server also saves them for reveal.",
      schema: postSchema,
      handler(input: z.infer<z.ZodObject<typeof postSchema>>) {
        return write(async () => {
          let draft: unknown = input.task;
          if (typeof draft === "string") {
            try {
              draft = JSON.parse(await readFile(draft, "utf8"));
            } catch {
              throw new ToolError("Could not read a JSON task package from that path.");
            }
          }
          let prepared;
          try {
            prepared = prepareTask(draft, { schema: input.hidden_tests.schema, files: input.hidden_tests.files });
          } catch (error) {
            throw new ToolError(error instanceof z.ZodError
              ? "Invalid task package or hidden tests. Check filenames and artifact fields."
              : "Check that the hidden tests use distinct filenames and fit within 12000 bytes.");
          }
          const { task, salt, hidden } = prepared;
          const { timestamp } = await client.publicClient.getBlock();
          const bidDeadline = timestamp + BigInt(input.bid_duration_seconds);
          const revealWindow = BigInt(input.reveal_duration_seconds);
          const expiredAt = bidDeadline + revealWindow + BigInt(input.delivery_duration_seconds ?? 300) + judgingSeconds(task);
          const record = { salt, hidden_tests: hidden };
          try {
            await mkdir(stateDir, { recursive: true, mode: 0o700 });
            await writeFile(revealPath(task.hidden_tests_commit), JSON.stringify(record), { flag: "wx", mode: 0o600 });
          } catch {
            throw new ToolError("Could not save the reveal material under AEM_STATE_DIR. No transaction was sent.");
          }
          let id;
          try {
            id = await client.postTask({
              task, evaluator: input.evaluator, maxBudget: BigInt(input.max_budget), bidDeadline, revealWindow, expiredAt,
            });
          } catch (error) {
            const message = error instanceof Error ? error.message : "";
            if (/^Job \d+ was created, but opening bidding failed\. Retry via openBidding\.$/.test(message)) {
              throw new ToolError(`${message} Reveal material is saved for commitment ${task.hidden_tests_commit}.`);
            }
            throw error;
          }
          return json({ job_id: id, bid_deadline: bidDeadline, expires_at: expiredAt, ...record });
        });
      },
    },
    place_bid: {
      description: "Bid below the current best price before the bid deadline. The requester and evaluator cannot bid.",
      schema: bidSchema,
      handler({ job_id, amount }: z.infer<z.ZodObject<typeof bidSchema>>) {
        return write(async () => json({ transaction_hash: (await client.placeBid(BigInt(job_id), BigInt(amount))).transactionHash }));
      },
    },
    award_task: {
      description: "After bidding closes, assign the best bidder, set the winning price, approve the token, and fund escrow. Retry this call to resume an incomplete award.",
      schema: jobId,
      handler({ job_id }: z.infer<z.ZodObject<typeof jobId>>) {
        return write(async () => {
          const receipt = await client.award(BigInt(job_id));
          return json({ job_id: BigInt(job_id), funded: true, transaction_hash: receipt?.transactionHash ?? null });
        });
      },
    },
    submit_delivery: {
      description: "As the funded job's winning worker, submit the raw Python content of the task's entrypoint file.",
      schema: deliveryInput,
      handler({ job_id, content }: z.infer<z.ZodObject<typeof deliveryInput>>) {
        return write(async () => {
          const id = BigInt(job_id);
          const { task } = await client.getArtifacts(id);
          if (!task) throw new ToolError("The task package has not been published.");
          const taskId = taskIdSchema.safeParse(Number(id));
          if (!taskId.success) throw new ToolError("This job ID is outside the delivery format's supported range.");
          const [job, market, block] = await Promise.all([
            client.getJob(id), client.getMarket(id), client.publicClient.getBlock(),
          ]);
          if (block.timestamp >= job.expiredAt - market.revealWindow - judgingSeconds(task)) {
            throw new ToolError("Too little time is left for the evaluator to judge this delivery before the escrow expires. Nothing was published.");
          }
          const receipt = await client.submitDelivery(id, {
            schema: "aem.delivery/0", task_id: taskId.data, files: { [task.entrypoint]: content },
          });
          return json({ transaction_hash: receipt.transactionHash });
        });
      },
    },
    reveal_hidden_tests: {
      description: "As the requester, publish the saved hidden tests and salt after delivery and before the reveal deadline.",
      schema: jobId,
      handler({ job_id }: z.infer<z.ZodObject<typeof jobId>>) {
        return write(async () => {
          const id = BigInt(job_id);
          const market = await client.getMarket(id);
          if (market.revealed) return json({ job_id: id, revealed: true, transaction_hash: null });
          let record;
          try {
            record = revealRecord.parse(JSON.parse(await readFile(revealPath(market.hiddenCommit), "utf8")));
          } catch {
            throw new ToolError("No usable reveal material for this job in AEM_STATE_DIR.");
          }
          const receipt = await client.revealHiddenTests(id, record.salt, record.hidden_tests);
          return json({ job_id: id, revealed: true, transaction_hash: receipt.transactionHash });
        });
      },
    },
    claim_refund: {
      description: "After an escrowed job's expiry, trigger a refund to the requester. Anyone can sign this transaction.",
      schema: jobId,
      handler({ job_id }: z.infer<z.ZodObject<typeof jobId>>) {
        return write(async () => json({ transaction_hash: (await client.claimRefund(BigInt(job_id))).transactionHash }));
      },
    },
    market_rules: {
      description: "Learn the bidding, escrow, delivery, reveal, evaluation, and refund rules in plain text.",
      schema: {},
      handler: () => plain(rules),
    },
  };
}

const postSchema = {
  task: z.union([taskDraftSchema, z.string().min(1)]).describe("Task package object or path to a local JSON file on the server. The commitment is generated for you."),
  max_budget: tokenAmount,
  bid_duration_seconds: duration.describe("Seconds from the current block timestamp until bidding closes."),
  reveal_duration_seconds: duration.describe("Seconds after delivery in which the requester can reveal."),
  delivery_duration_seconds: duration.optional().describe("Seconds from bid deadline until the delivery cutoff. Defaults to 300."),
  evaluator: z.string().regex(/^0x[\da-fA-F]{40}$/).refine((value) => isAddress(value)).transform((value) => getAddress(value))
    .describe("Evaluator's Ethereum address."),
  hidden_tests: hiddenInput.describe("Private aem.hidden/0 document with a files map. A new salt is generated."),
};
const bidSchema = { ...jobId, amount: tokenAmount };
const deliveryInput = { ...jobId, content: z.string().describe("Complete entrypoint source as plain text.") };

export function createMcpServer(tools: ReturnType<typeof createToolHandlers>) {
  const server = new McpServer({ name: "aem-market", version: "0.0.0" });
  function register<Shape extends z.ZodRawShape>(name: string, tool: {
    description: string;
    schema: Shape;
    handler: (input: z.infer<z.ZodObject<Shape>>) => CallToolResult | Promise<CallToolResult>;
  }) {
    server.registerTool(name, { description: tool.description, inputSchema: z.object(tool.schema as z.ZodRawShape).strict() }, async (input) => {
      try {
        return await tool.handler(input as z.infer<z.ZodObject<Shape>>);
      } catch (error) {
        if (error instanceof ToolError) return plain(error.message, true);
        // Underlying RPC errors can contain credentials in URLs or request details.
        return plain("Market operation failed. Check the job state, deadlines, signer, and RPC configuration.", true);
      }
    });
  }
  register("list_tasks", tools.list_tasks);
  register("get_task", tools.get_task);
  register("post_task", tools.post_task);
  register("place_bid", tools.place_bid);
  register("award_task", tools.award_task);
  register("submit_delivery", tools.submit_delivery);
  register("reveal_hidden_tests", tools.reveal_hidden_tests);
  register("claim_refund", tools.claim_refund);
  register("market_rules", tools.market_rules);
  return server;
}
