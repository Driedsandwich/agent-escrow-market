import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { JobStatus, MarketClient, erc20Abi, hashBytes, prepareTask } from "@aem/core";
import { createWalletClient, http, parseAbi, zeroAddress } from "viem";
import type { Abi, Address, Hex } from "viem";
import { foundry } from "viem/chains";
import { expect, it, vi } from "vitest";
import { pollOnce } from "../../evaluator/src/service.js";
import { evaluate } from "../../evaluator/src/evaluate.js";

vi.mock("../../evaluator/src/evaluate.js", () => ({ evaluate: vi.fn() }));

const available = ["anvil", "forge"].every((command) => spawnSync(command, ["--version"], { stdio: "ignore" }).status === 0);
const repository = new URL("../../../", import.meta.url);
const require = createRequire(import.meta.url);
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`examples/normalize-date/${name}.json`, repository), "utf8"));

it.skipIf(!available)("settles an Anvil job through MarketClient and the evaluator loop with a stubbed evaluate", async () => {
  const root = mkdtempSync(join(tmpdir(), "aem-anvil-test-"));
  const chain = spawn("anvil", ["--host", "127.0.0.1", "--port", "0", "--hardfork", "cancun"], { stdio: ["ignore", "pipe", "ignore"] });
  const lines = createInterface({ input: chain.stdout });
  try {
    const rpcUrl = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Anvil did not start")), 10_000);
      chain.once("error", reject);
      chain.once("exit", () => reject(new Error("Anvil exited before startup")));
      lines.on("line", (line) => {
        const match = line.match(/Listening on (127\.0\.0\.1:\d+)/);
        if (match) {
          clearTimeout(timeout);
          resolve(`http://${match[1]}`);
        }
      });
      chain.once("close", () => clearTimeout(timeout));
    });

    cpSync(new URL("contracts/src", repository), join(root, "src"), { recursive: true });
    cpSync(new URL("contracts/foundry.toml", repository), join(root, "foundry.toml"));
    const libraries = join(root, "lib", "openzeppelin-contracts");
    mkdirSync(libraries, { recursive: true });
    cpSync(dirname(require.resolve("@openzeppelin/contracts/package.json")), join(libraries, "contracts"), { recursive: true });
    execFileSync("forge", ["build", "--root", root, "--use", process.env.AEM_SOLC_PATH || "0.8.28"],
      { cwd: root, encoding: "utf8", timeout: 90_000 });

    const defaults = { rpcUrl, chainId: foundry.id };
    const bootstrap = new MarketClient({ ...defaults, coreAddress: zeroAddress, hookAddress: zeroAddress });
    const wallet = createWalletClient({ chain: foundry, transport: http(rpcUrl) });
    const [requester, worker, evaluator] = await wallet.getAddresses();
    if (!requester || !worker || !evaluator) throw new Error("Expected three Anvil dev accounts");
    async function deploy(name: string, args: Address[] = []) {
      const artifact: { abi: Abi; bytecode: { object: Hex } } = JSON.parse(readFileSync(join(root, "out", `${name}.sol`, `${name}.json`), "utf8"));
      const hash = await wallet.deployContract({ account: requester!, abi: artifact.abi, bytecode: artifact.bytecode.object, args });
      const receipt = await bootstrap.publicClient.waitForTransactionReceipt({ hash });
      expect(receipt.status).toBe("success");
      return receipt.contractAddress!;
    }
    const token = await deploy("TestUSD");
    const coreAddress = await deploy("AgenticCommerce", [token]);
    const hookAddress = await deploy("PayOnPassHook", [coreAddress]);
    const options = { ...defaults, coreAddress, hookAddress };
    const requesterClient = new MarketClient({ ...options, account: requester });
    const workerClient = new MarketClient({ ...options, account: worker });
    const evaluatorClient = new MarketClient({ ...options, account: evaluator });

    const mint = await wallet.writeContract({
      account: requester, address: token, abi: parseAbi(["function mint(address to, uint256 amount)"]),
      functionName: "mint", args: [requester, 50_000_000n],
    });
    await bootstrap.publicClient.waitForTransactionReceipt({ hash: mint });
    const balance = (account: Address) => bootstrap.publicClient.readContract({
      address: token, abi: erc20Abi, functionName: "balanceOf", args: [account],
    });

    const { schema, files } = fixture("hidden");
    const { task, hidden, salt } = prepareTask(fixture("task"), { schema, files });
    const { timestamp } = await requesterClient.publicClient.getBlock();
    const id = await requesterClient.postTask({
      task, evaluator, maxBudget: 50_000_000n, bidDeadline: timestamp + 30n, revealWindow: 30n, expiredAt: timestamp + 180n,
    });
    await workerClient.placeBid(id, 25_000_000n);
    expect(await requesterClient.getBids(id)).toMatchObject([{ bidder: worker, amount: 25_000_000n }]);
    const rpc = createWalletClient({ chain: foundry, transport: http(rpcUrl) });
    await rpc.request({ method: "evm_increaseTime", params: [30] });
    await rpc.request({ method: "evm_mine" });
    await requesterClient.award(id);
    expect(await balance(coreAddress)).toBe(25_000_000n);
    await workerClient.submitDelivery(id, { ...fixture("delivery"), task_id: Number(id) });

    await pollOnce(evaluatorClient);
    expect(evaluate).not.toHaveBeenCalled();
    await requesterClient.revealHiddenTests(id, salt, hidden);
    vi.mocked(evaluate).mockImplementation(async (_task, delivery) => ({
      schema: "aem.report/0", task_id: Number(id), delivery_hash: hashBytes(delivery as Uint8Array),
      visible: { passed: 8, total: 8 }, hidden: { revealed: true, passed: 6, total: 6 },
      delivery_valid: true, verdict: "complete", reason: "Stub passed",
      runner: { image: "stub", network: "none", seconds: 0 },
    }));
    await pollOnce(evaluatorClient);

    expect(evaluate).toHaveBeenCalledWith(task, expect.any(Uint8Array), expect.any(Uint8Array), { taskId: Number(id), hiddenSalt: salt });
    expect(await requesterClient.getJob(id)).toMatchObject({ status: JobStatus.Completed, provider: worker });
    expect(await requesterClient.getArtifacts(id)).toMatchObject({ task, hidden: { ...hidden, salt }, report: { verdict: "complete" } });
    expect(await balance(requester)).toBe(25_000_000n);
    expect(await balance(worker)).toBe(25_000_000n);
    expect(await balance(coreAddress)).toBe(0n);
  } finally {
    lines.close();
    if (chain.exitCode === null && chain.signalCode === null) {
      chain.kill();
      await once(chain, "close");
    }
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
