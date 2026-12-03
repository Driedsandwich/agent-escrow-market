import { describe, expect, it, vi } from "vitest";
import { decodeAbiParameters, decodeFunctionData, encodeEventTopics, zeroAddress, zeroHash } from "viem";
import type { Hex } from "viem";
import {
  JobStatus, MarketClient, encodeArtifact, erc8183Abi, hashBytes, hiddenTestsCommitment, openParamsAbi,
} from "../src/index.js";
import type { Task } from "../src/index.js";
import { encodeAbiParameters, getAbiItem } from "viem";

const core = "0x0000000000000000000000000000000000000001";
const hook = "0x0000000000000000000000000000000000000002";
const requester = "0x0000000000000000000000000000000000000003";
const evaluator = "0x0000000000000000000000000000000000000004";
const id = 42n;
const hidden = encodeArtifact({ schema: "aem.hidden/0", files: {} });
const task: Task = {
  schema: "aem.task/0", title: "Task", language: "python", entrypoint: "solution.py",
  function: "solve", description: "Solve a task.",
  visible_tests: { "test_visible.py": "def test_solve(): pass\n" },
  hidden_tests_commit: hiddenTestsCommitment(hidden, zeroHash),
  limits: { timeout_seconds: 5, max_delivery_bytes: 500 },
};

const txn = zeroHash;
const marketClient = (account = requester) =>
  new MarketClient({ rpcUrl: "http://127.0.0.1:8545", chainId: 31337, coreAddress: core, hookAddress: hook, account });

describe("MarketClient", () => {
  it("opens bidding on the mined job ID and uses the OpenParams tuple encoding", async () => {
    const client = marketClient();
    const created = getAbiItem({ abi: erc8183Abi, name: "JobCreated" });
    const send = vi.fn().mockResolvedValue(txn);
    // Substitute transport methods at the client boundary while using actual ABI decoding.
    vi.spyOn(client as unknown as { requireWallet: () => unknown }, "requireWallet")
      .mockReturnValue({ sendTransaction: send });
    vi.spyOn(client.publicClient, "waitForTransactionReceipt").mockResolvedValue({
      status: "success",
      logs: [{
        address: core,
        topics: encodeEventTopics({
          abi: [created], eventName: "JobCreated", args: { jobId: id, client: requester, provider: zeroAddress },
        }),
        data: encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [evaluator, 200n]),
      }],
    } as Awaited<ReturnType<typeof client.publicClient.waitForTransactionReceipt>>);

    await expect(client.postTask({
      task, evaluator, expiredAt: 200n, bidDeadline: 100n, revealWindow: 30n, maxBudget: 50n,
    })).resolves.toBe(id);
    const calls = send.mock.calls.map(([{ data }]) => decodeFunctionData({ abi: erc8183Abi, data: data as Hex }));
    expect(calls[0]).toEqual({
      functionName: "createJob", args: [zeroAddress, evaluator, 200n, task.description, hook],
    });
    expect(calls[1]).toMatchObject({ functionName: "setBudget", args: [id, 50n, expect.any(String)] });
    expect(decodeAbiParameters(openParamsAbi, calls[1]!.args![2] as Hex)).toEqual([{
      bidDeadline: 100n, revealWindow: 30n, hiddenCommit: task.hidden_tests_commit, taskPackage: encodeArtifact(task),
    }]);
  });

  it("verifies exact hidden bytes against the commitment in TaskPosted", async () => {
    const client = marketClient();
    const delivery = encodeArtifact({ schema: "aem.delivery/0", task_id: 42, files: { "solution.py": "" } });
    const packageBytes = encodeArtifact(task);
    const forged = encodeArtifact({ schema: "aem.hidden/0", files: { "test_hidden.py": "# different" } });

    const getLogs = vi.spyOn(client.publicClient, "getLogs").mockImplementation(async (filter) => {
      const args = {
        TaskPosted: { taskPackage: packageBytes, packageHash: hashBytes(packageBytes), hiddenCommit: task.hidden_tests_commit },
        DeliveryPublished: { delivery, deliverable: hashBytes(delivery) },
        HiddenTestsRevealed: { hiddenTests: forged, hiddenTestsHash: hashBytes(forged), salt: zeroHash },
      }[filter?.event?.name ?? ""];
      return args ? [{ args }] : [];
    });
    await expect(client.getArtifacts(id, 12n)).rejects.toThrow("Hidden tests commitment hash mismatch");
    expect(getLogs).toHaveBeenCalledWith(expect.objectContaining({
      address: hook, args: { jobId: id }, toBlock: 12n,
    }));
    getLogs.mockRestore();
  });

  it("does not re-award or re-fund a job after a completed funding step", async () => {
    const client = marketClient();
    const wallet = { account: { address: requester }, sendTransaction: vi.fn() };
    vi.spyOn(client as unknown as { requireWallet: () => unknown }, "requireWallet").mockReturnValue(wallet);
    vi.spyOn(client, "getJob").mockResolvedValue({
      status: JobStatus.Funded, client: requester, evaluator, provider: evaluator, hook,
      budget: 25n, expiredAt: 200n, description: task.description,
    });
    vi.spyOn(client, "getMarket").mockResolvedValue({
      bestBid: 25n, maxBudget: 50n, bestBidder: evaluator, bidDeadline: 100n, revealWindow: 30n,
      awarded: true, opened: true, submittedAt: 0n, revealed: false, hiddenCommit: task.hidden_tests_commit,
      hiddenTestsHash: zeroHash, packageHash: hashBytes(encodeArtifact(task)),
    });
    await expect(client.award(id)).resolves.toBeUndefined();
    expect(wallet.sendTransaction).not.toHaveBeenCalled();
  });
});
