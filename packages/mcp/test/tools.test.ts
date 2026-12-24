import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobStatus, canonicalBytes, hiddenTestsCommitment } from "@aem/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMcpServer, createToolHandlers } from "../src/tools.js";

const address = "0x0000000000000000000000000000000000000001";
const hook = "0x0000000000000000000000000000000000000002";
const evaluator = "0x0000000000000000000000000000000000000003";
const tx = { transactionHash: "0x123" };
const task = {
  schema: "aem.task/0", title: "Sample", description: "Implement parse()", language: "python",
  function: "parse", entrypoint: "answer.py", visible_tests: { "test_visible.py": "assert True" },
  limits: { timeout_seconds: 5, max_delivery_bytes: 400 },
};
const hidden = { schema: "aem.hidden/0", files: { "test_hidden.py": "assert False" } };
const post = { task, hidden_tests: hidden, max_budget: "50000000", bid_duration_seconds: 20, reveal_duration_seconds: 15, evaluator };

function fakeMarket() {
  const job = { id: 7n, hook, client: address, provider: address, evaluator, status: JobStatus.Submitted, description: task.description, budget: 25n, expiredAt: 500n };
  const market = { maxBudget: 50n, bestBid: 25n, bestBidder: address, bidDeadline: 120n, revealWindow: 15n, submittedAt: 160n, opened: true, revealed: false };
  return {
    accountAddress: address, hookAddress: hook,
    publicClient: { getBlock: vi.fn(async () => ({ number: 80n, timestamp: 100n })) },
    listJobs: vi.fn(async () => [job, { ...job, id: 8n, hook: address }]),
    getJob: vi.fn(async () => job),
    getMarket: vi.fn(async () => ({ ...market, hiddenCommit: "0x" + "00".repeat(32) })),
    getBids: vi.fn(async () => [{ bidder: address, amount: 25n, blockNumber: 80n, transactionHash: tx.transactionHash }]),
    getArtifacts: vi.fn(async () => ({
      task, delivery: { schema: "aem.delivery/0", files: { "answer.py": "source" } },
      hidden: { ...hidden, salt: "public" }, report: { verdict: "reject" },
    })),
    postTask: vi.fn(async () => 7n),
    placeBid: vi.fn(async () => tx), award: vi.fn(async () => tx),
    submitDelivery: vi.fn(async () => tx), revealHiddenTests: vi.fn(async () => tx),
    claimRefund: vi.fn(async () => tx),
  };
}

describe("market MCP tools", () => {
  let fake: ReturnType<typeof fakeMarket>;
  let path: string;
  let client: Client;
  let server: ReturnType<typeof createMcpServer>;

  async function connect(readOnly = false) {
    const market = { ...fake, accountAddress: readOnly ? undefined : fake.accountAddress };
    server = createMcpServer(createToolHandlers(market as unknown as Parameters<typeof createToolHandlers>[0], path));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: "test", version: "0" });
    await client.connect(clientTransport);
  }

  function call(name: string, args: Record<string, unknown> = {}) {
    return client.callTool({ name, arguments: args });
  }

  beforeEach(async () => {
    fake = fakeMarket();
    path = await mkdtemp(join(tmpdir(), "aem-mcp-test-"));
  });

  afterEach(async () => {
    await client?.close();
    await server?.close();
    await rm(path, { recursive: true, force: true });
  });

  it("exposes tool schemas and explains market rules without a wallet", async () => {
    await connect(true);
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).toEqual([
      "list_tasks", "get_task", "post_task", "place_bid", "award_task", "submit_delivery",
      "reveal_hidden_tests", "claim_refund", "market_rules",
    ]);
    expect(tools.find(({ name }) => name === "post_task")?.inputSchema.required).toContain("evaluator");
    expect((await call("market_rules")).content).toMatchObject([{ text: expect.stringContaining("An earlier bid wins a tie") }]);
  });

  it("lists only this hook's jobs and reads the detailed artifacts at the same block", async () => {
    await connect(true);
    expect((await call("list_tasks")).structuredContent).toMatchObject({ tasks: [
      { job_id: "7", status: "Submitted", budget: "25", max_budget: "50", best_bid: { amount: "25" },
        bid_deadline: "120", reveal_deadline: "175", expires_at: "500" },
    ] });
    expect((await call("get_task", { job_id: 7 })).structuredContent).toMatchObject({
      task, bids: [{ bidder: address, amount: "25" }], delivery: { files: { "answer.py": "source" } },
      hidden, report: { verdict: "reject" },
    });
    expect(fake.getArtifacts).toHaveBeenCalledWith(7n, 80n);
    expect(fake.getBids).toHaveBeenCalledWith(7n, 80n);
  });

  it.each(["inline", "file"])("generates, persists, and reloads the reveal for %s task input", async (source) => {
    await connect();
    const draft = new URL("../../../examples/normalize-date/task.json", import.meta.url);
    const rawTask = source === "inline" ? task : JSON.parse(await readFile(draft, "utf8"));
    const input = source === "inline" ? task : decodeURIComponent(draft.pathname);
    const result = await call("post_task", { ...post, task: input });
    // Bidding ends at 120. Add the 15-second reveal window, 300 seconds to deliver, the test limit and 30 seconds to settle.
    const expiredAt = 465n + BigInt(rawTask.limits.timeout_seconds);
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ job_id: "7", bid_deadline: "120", expires_at: String(expiredAt), hidden_tests: hidden });
    const { salt } = result.structuredContent as { salt: `0x${string}` };
    const commitment = hiddenTestsCommitment(canonicalBytes(hidden), salt);
    expect(fake.postTask).toHaveBeenCalledWith({
      task: { ...rawTask, hidden_tests_commit: commitment }, evaluator, maxBudget: 50_000_000n,
      bidDeadline: 120n, revealWindow: 15n, expiredAt,
    });
    const stored = join(path, `${commitment}.json`);
    expect(JSON.parse(await readFile(stored, "utf8"))).toEqual({ salt, hidden_tests: hidden });
    expect((await stat(stored)).mode & 0o777).toBe(0o600);

    // A fresh handler has only the persisted file and on-chain commitment.
    const market = await fakeMarket().getMarket();
    fake.getMarket.mockResolvedValue({ ...market, hiddenCommit: commitment });
    await client.close();
    await server.close();
    await connect();
    expect((await call("reveal_hidden_tests", { job_id: "7" })).structuredContent).toMatchObject({ revealed: true, transaction_hash: tx.transactionHash });
    expect(fake.revealHiddenTests).toHaveBeenCalledWith(7n, salt, hidden);
  });

  it("delegates bidding, awarding, submitting the entrypoint, and refunds to MarketClient", async () => {
    await connect();
    const job = { job_id: "7" };
    expect((await call("place_bid", { ...job, amount: "30" })).isError).toBeFalsy();
    expect((await call("award_task", job)).structuredContent).toMatchObject({ funded: true });
    expect((await call("submit_delivery", { ...job, content: "def parse(): pass\n" })).isError).toBeFalsy();
    // Expiry 500, reveal window 15, test limit 5 and 30 seconds to settle leave 449 as the last second.
    fake.submitDelivery.mockClear();
    fake.publicClient.getBlock.mockResolvedValue({ number: 80n, timestamp: 450n });
    expect((await call("submit_delivery", { ...job, content: "def parse(): pass\n" })).isError).toBe(true);
    expect(fake.submitDelivery).not.toHaveBeenCalled();
    fake.publicClient.getBlock.mockResolvedValue({ number: 80n, timestamp: 449n });
    expect((await call("submit_delivery", { ...job, content: "def parse(): pass\n" })).isError).toBeFalsy();
    expect((await call("claim_refund", job)).isError).toBeFalsy();
    expect(fake.placeBid).toHaveBeenCalledWith(7n, 30n);
    expect(fake.award).toHaveBeenCalledWith(7n);
    expect(fake.submitDelivery).toHaveBeenCalledWith(7n, {
      schema: "aem.delivery/0", task_id: 7, files: { "answer.py": "def parse(): pass\n" },
    });
    expect(fake.claimRefund).toHaveBeenCalledWith(7n);
  });

  it("returns a clear read-only error for every write tool", async () => {
    await connect(true);
    for (const [name, input] of [
      ["post_task", post], ["place_bid", { job_id: 7, amount: "3" }], ["award_task", { job_id: 7 }],
      ["submit_delivery", { job_id: 7, content: "x" }], ["reveal_hidden_tests", { job_id: 7 }], ["claim_refund", { job_id: 7 }],
    ] as const) {
      expect(await call(name, input)).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("read-only") }] });
    }
    expect(fake.getMarket).not.toHaveBeenCalled();
    expect(fake.postTask).not.toHaveBeenCalled();
    expect(await readdir(path)).toEqual([]);
  });

  it("refuses an argument name no tool uses", async () => {
    await connect();
    const { tools } = await client.listTools();
    for (const { name } of tools) {
      const result = await call(name, { not_an_argument: 1 });
      expect(result.isError, name).toBe(true);
      expect(JSON.stringify(result.content), name).toContain("not_an_argument");
    }
  });

  it("validates inputs and hides underlying RPC error details", async () => {
    await connect();
    await expect(call("place_bid", { job_id: -1, amount: "0" })).resolves.toMatchObject({ isError: true });
    expect(fake.placeBid).not.toHaveBeenCalled();
    fake.placeBid.mockRejectedValueOnce(new Error("private RPC credential"));
    const error = await call("place_bid", { job_id: 7, amount: "4" });
    expect(error.isError).toBe(true);
    expect(JSON.stringify(error)).not.toContain("private RPC credential");
    expect((await call("place_bid", { job_id: 7, amount: "3" })).isError).toBeFalsy();
  });
});
