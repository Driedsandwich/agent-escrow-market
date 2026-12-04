import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { schnorr } from "@noble/curves/secp256k1.js";
import {
  buildCallTx, buildDeployTx, evmSigHash, evmTxHex, vtxoId, signEVMTx,
} from "@tachibtc/tachi-sdk-ts";
import {
  createPublicClient, encodeAbiParameters, encodeEventTopics, encodeFunctionData,
  encodeFunctionResult, getAbiItem, http, parseAbi, toEventSelector, zeroAddress, zeroHash,
} from "viem";
import { MarketClient, encodeArtifact, erc8183Abi, hashBytes, openParamsAbi, payOnPassHookAbi } from "../../../packages/core/dist/index.js";
import type { Task } from "../../../packages/core/dist/index.js";
import { createBoardRpc } from "../board-rpc.js";
import { TachiSigner, createTachiDriver } from "../driver.js";
import { tachiIdentity } from "../identity.js";
import { TACHI_CHAIN_ID, TachiRpc } from "../rpc.js";

const core = "0x0000000000000000000000000000000000001010";
const hook = "0x0000000000000000000000000000000000001020";
const evaluator = "0x0000000000000000000000000000000000001030";
const height = 2_061_540;
const timestamp = 1_796_331_458;
// Fixed public test scalar. This suite talks only to the loopback fake.
const testKey = "0".repeat(63) + "1";
const identity = tachiIdentity(testKey);
const logTx = "bec78a43c8e4f6f9df1ad5c446ddc6cab549bdfb4f24cd6f2ee12867d20c2f50";
const blockHash = "8991B8BBAB3FC8B7733D6CAE68FBCDC70F1D8C9051515DC0AC70BD4186BDC5A7";
const gasCoin = "aa".repeat(32);
const extraCoin = "bb".repeat(32);
const lockedCoin = "cc".repeat(32);
const expiredAt = 1_796_332_458n;
const countAbi = parseAbi(["function count() view returns (uint256)"]);
const task: Task = {
  schema: "aem.task/0", title: "Task", language: "python", entrypoint: "solution.py",
  function: "solve", description: "Solve a task.",
  visible_tests: { "test_visible.py": "def test_solve(): pass\n" },
  hidden_tests_commit: zeroHash,
  limits: { timeout_seconds: 5, max_delivery_bytes: 500 },
};
const job = { client: identity.address, provider: zeroAddress, evaluator, hook, budget: 50n, expiredAt, status: 0, description: task.description } as const;
const jobCreated = getAbiItem({ abi: erc8183Abi, name: "JobCreated" });
const taskPosted = getAbiItem({ abi: payOnPassHookAbi, name: "TaskPosted" });
const createdLog = {
  address: core, log_index: 0,
  topics: encodeEventTopics({ abi: [jobCreated], eventName: "JobCreated", args: { jobId: 42n, client: identity.address, provider: zeroAddress } }),
  data: encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [evaluator, expiredAt]),
};

type Request = { method?: string; url: URL; body: Record<string, unknown> | undefined };
type Reply = { json: unknown; height?: number } | { status: number; text: string };

async function fake(t: TestContext, reply: (request: Request) => Reply | Promise<Reply>) {
  const requests: Request[] = [];
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;
      if (body) assert.equal(req.headers["content-type"], "application/json");
      assert.equal(req.headers["x-api-key"], undefined);
      const request = { method: req.method, url: new URL(req.url!, "http://localhost"), body };
      requests.push(request);
      const result = await reply(request);
      if ("status" in result) {
        res.writeHead(result.status).end(result.text);
      } else {
        res.writeHead(200, { "Content-Type": "application/json", "X-Tachi-Height": result.height ?? height });
        res.end(JSON.stringify(result.json));
      }
    } catch (error) {
      t.diagnostic(String(error));
      res.writeHead(500).end(String(error));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { rpcUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

function clientFor(rpcUrl: string, privateKey?: string, fromBlock = BigInt(height)) {
  return new MarketClient({
    rpcUrl, chainId: TACHI_CHAIN_ID, coreAddress: core, hookAddress: hook, fromBlock,
    driver: createTachiDriver({ rpcUrl, fromBlock, privateKey, wait: { pollMs: 1, timeoutMs: 100 } }),
  });
}

function receipt(txHash: string, options: { status?: 0 | 1; deploy?: boolean; logs?: unknown[] } = {}) {
  return {
    tx_hash: txHash, height, tx_index: 2, block_time: timestamp, from: identity.address.toLowerCase(),
    bitcoin_address: identity.bitcoinAddress,
    ...(options.deploy ? { contract_address: hook } : { to: core }),
    gas_limit: 75_000, gas_price: 1, fee_sats: 60, refund_sats: 15, refund_vtxo_id: extraCoin,
    status: options.status ?? 1, gas_used: 60_000, logs: options.logs ?? [],
    ...(options.status === 0 ? { error: "execution reverted", return_data: "0x" } : {}),
  };
}

function txHash(tx: string) {
  return createHash("sha256").update(Buffer.from(tx, "hex")).digest("hex");
}

function commonFunding(request: Request, amount = 100, nonce = 7, coin = gasCoin): Reply {
  assert.equal(request.method, "GET");
  assert.equal(request.url.searchParams.get("address"), identity.pubkey);
  if (request.url.pathname === "/tachi_nonce") {
    return { json: { address: identity.pubkey, nonce, next_nonce: nonce + 1 } };
  }
  assert.equal(request.url.pathname, "/tachi_addressVtxos");
  const vtxos = [
    { id: lockedCoin, amount: 999, locked: true, spent: false },
    { id: coin, amount, locked: false, spent: false },
    { id: extraCoin, amount: 25, locked: false, spent: true },
  ].map((entry) => ({ ...entry, owner: identity.pubkey, height: height - 1, script: "" }));
  return { json: { pubkey: identity.pubkey, vtxos, count: vtxos.length } };
}

function checkTx(hash: string, code = 0) {
  return { jsonrpc: "2.0", id: -1, result: { code, data: "", log: code ? "nonce mismatch" : "", hash: hash.toUpperCase() } };
}

test("MarketClient reads block time and hash, ABI state and indexed job artifacts", async (t) => {
  const packageBytes = encodeArtifact(task);
  const { rpcUrl, requests } = await fake(t, ({ url, method, body }) => {
    switch (url.pathname) {
      case "/tachi_listBlocks":
        assert.equal(url.searchParams.get("page_size"), "1");
        return { json: { blocks: [{ height, hash: blockHash, time: timestamp, tx_count: 1, epoch: height - 1 }] } };
      case "/tachi_getBlockHeader":
        assert.equal(url.searchParams.get("height"), String(height));
        return { json: { height, hash: blockHash, time: timestamp, prev_hash: "A1".repeat(32), epoch: height - 1 } };
      case "/tachi_evmCall":
        assert.equal(method, "POST");
        assert.deepEqual(body, { to: core, data: encodeFunctionData({ abi: erc8183Abi, functionName: "getJob", args: [42n] }) });
        return { json: { status: 1, gas_used: 23_466, return_data: encodeFunctionResult({ abi: erc8183Abi, functionName: "getJob", result: job }), logs: [] } };
      case "/tachi_evmLogs": {
        assert.equal(url.searchParams.get("from_height"), String(height));
        assert.equal(url.searchParams.get("to_height"), String(height));
        const topic = url.searchParams.get("topic0");
        const indexed = { tx_hash: logTx, height, tx_index: 0 };
        if (topic === toEventSelector(jobCreated)) {
          assert.equal(url.searchParams.get("address"), core);
          return { json: { logs: [{ ...indexed, ...createdLog }], scanned_to: height, truncated: false } };
        }
        assert.equal(url.searchParams.get("address"), hook);
        assert.equal(url.searchParams.get("topic1"), encodeAbiParameters([{ type: "uint256" }], [42n]));
        const logs = topic === toEventSelector(taskPosted) ? [{
          ...indexed, address: hook, log_index: 0,
          topics: encodeEventTopics({ abi: [taskPosted], eventName: "TaskPosted", args: { jobId: 42n, client: identity.address } }),
          data: encodeAbiParameters(
            taskPosted.inputs.filter((input) => !("indexed" in input && input.indexed)),
            [50n, BigInt(timestamp + 10), 100n, zeroHash, hashBytes(packageBytes), packageBytes],
          ),
        }] : [];
        return { json: { logs, scanned_to: height, truncated: false } };
      }
      default: throw new Error(`Unexpected ${url.pathname}`);
    }
  });

  const client = clientFor(rpcUrl);
  assert.equal(client.accountAddress, undefined);
  const block = await client.publicClient.getBlock();
  assert.equal(block.number, BigInt(height));
  assert.equal(block.timestamp, BigInt(timestamp));
  assert.equal(block.hash, `0x${blockHash.toLowerCase()}`);
  const anchored = await client.publicClient.getBlock({ blockNumber: block.number });
  assert.equal(anchored.hash, block.hash);
  assert.deepEqual(await client.listJobs(block.number), [{ id: 42n, ...job }]);
  assert.deepEqual(await client.getArtifacts(42n, block.number), { task, delivery: null, hidden: null, report: null });
  await assert.rejects(client.placeBid(42n, 10n), /requires a signing account/);
  assert.ok(requests.every(({ url }) => url.pathname !== "/tachi_txBroadcastSync"));
});

test("log scans respect the daemon window, resume after truncation and reject a stalled cursor", async (t) => {
  const ranges: number[][] = [];
  let stalled = false;
  const { rpcUrl } = await fake(t, ({ url }) => {
    assert.equal(url.pathname, "/tachi_evmLogs");
    const from = Number(url.searchParams.get("from_height"));
    const to = Number(url.searchParams.get("to_height"));
    ranges.push([from, to]);
    return { json: { logs: [], truncated: from === height, scanned_to: stalled ? from - 1 : from === height ? height + 9 : to } };
  });
  const read = clientFor(rpcUrl).publicClient;
  const filter = { address: core, event: jobCreated, fromBlock: BigInt(height), toBlock: BigInt(height + 2009), strict: true } as const;
  assert.deepEqual(await read.getLogs(filter), []);
  assert.deepEqual(ranges, [[height, height + 1999], [height + 10, height + 2009]]);
  stalled = true;
  await assert.rejects(read.getLogs(filter), /incomplete or invalid log range/i);
});

test("pinned reads fail when the response is from a different committed height", async (t) => {
  const { rpcUrl } = await fake(t, ({ url, body }) => {
    assert.equal(url.pathname, "/tachi_evmCall");
    assert.equal(body?.height, undefined);
    return { height: height + 1, json: { status: 1, gas_used: 23_466, return_data: `0x${"0".repeat(63)}1`, logs: [] } };
  });
  const read = clientFor(rpcUrl).publicClient;
  const call = { abi: countAbi, address: core, functionName: "count" } as const;
  await assert.rejects(read.readContract({ ...call, blockNumber: BigInt(height) }), /snapshot moved/);
  assert.equal(await read.readContract(call), 1n);
});

test("MarketClient posts a job, polls Signet's pending response, and uses the mined JobCreated ID", async (t) => {
  const sent: string[] = [];
  const settled = new Set<string>();
  let pendingReads = 0;
  let sims = 0;
  const { rpcUrl } = await fake(t, async (request) => {
    const { url, body, method } = request;
    if (url.pathname === "/tachi_evmCall") {
      assert.equal(method, "POST");
      assert.equal(body?.to, core);
      assert.equal(body?.from, identity.address);
      assert.equal(body?.gas, 1_000_000);
      sims++;
      return { json: { status: 1, gas_used: 60_000, logs: [] } };
    }
    if (url.pathname === "/tachi_txBroadcastSync") {
      assert.equal(method, "POST");
      const tx = String(body?.tx);
      assert.match(tx, /^0109[0-9a-f]+$/);
      const { pubkey } = identity;
      const expected = buildCallTx({
        inputs: sent.length ? [newCoin(sent[0]!)] : [gasCoin],
        outputs: [{ owner: pubkey, amount: sent.length ? 25n : 100n }],
        pubKey: pubkey, nonce: 7n + BigInt(sent.length), gasLimit: 75_000n, gasPrice: 1n,
        to: core,
        data: sent.length ? lastExpectedSetBudget : encodeFunctionData({
          abi: erc8183Abi, functionName: "createJob", args: [zeroAddress, evaluator, expiredAt, task.description, hook],
        }),
      });
      // The 64-byte signature follows the x-only public key and big-endian length.
      const signatureStart = tx.indexOf(pubkey + "0040") + pubkey.length + 4;
      assert.ok(signatureStart > pubkey.length);
      const signed = { ...expected, signature: Buffer.from(tx.slice(signatureStart, signatureStart + 128), "hex") };
      assert.ok(schnorr.verify(signed.signature, await evmSigHash(expected), Buffer.from(pubkey, "hex")));
      assert.equal(tx, evmTxHex(signed));
      sent.push(tx);
      return { json: checkTx(txHash(tx)) };
    }
    if (url.pathname === "/tachi_evmReceipt") {
      const hash = url.searchParams.get("hash")!;
      assert.equal(hash, txHash(sent.at(-1)!));
      if (!pendingReads++) return { status: 400, text: "no evm receipt for tx\n" };
      settled.add(hash);
      return { json: receipt(hash, { logs: sent.length === 1 ? [createdLog] : [] }) };
    }
    return commonFunding(request, settled.size ? 100 : 175, 7 + settled.size, settled.size ? newCoin(sent[0]!) : gasCoin);
  });

  function newCoin(tx: string) {
    return createHash("sha256").update(Buffer.from(txHash(tx), "hex")).update(Buffer.alloc(4)).digest("hex");
  }

  const lastExpectedSetBudget = encodeFunctionData({
    abi: erc8183Abi, functionName: "setBudget",
    args: [42n, 50n, encodeAbiParameters(openParamsAbi, [{
      bidDeadline: BigInt(timestamp + 10), revealWindow: 100n, hiddenCommit: zeroHash, taskPackage: encodeArtifact(task),
    }])],
  });
  const client = clientFor(rpcUrl, testKey);
  assert.equal(await client.postTask({ task, evaluator, expiredAt, bidDeadline: BigInt(timestamp + 10), revealWindow: 100n, maxBudget: 50n }), 42n);
  assert.equal(sims, 2);
  assert.equal(sent.length, 2);
  assert.equal(settled.size, 2);
});

test("deploy sends init code, clamps gas, and handles exact funding without a zero change output", async (t) => {
  const initCode = "0x60006000f3";
  let hash: string | undefined;
  const { rpcUrl } = await fake(t, async (request) => {
    const { url, body } = request;
    if (url.pathname === "/tachi_evmCall") {
      assert.deepEqual(body, { from: identity.address, data: initCode, gas: 1_000_000 });
      return { json: { status: 1, gas_used: 985_546, logs: [] } };
    }
    if (url.pathname === "/tachi_txBroadcastSync") {
      const tx = String(body?.tx);
      const draft = buildDeployTx({ pubKey: identity.pubkey, nonce: 7n, initCode, gasLimit: 1_000_000n, inputs: [gasCoin] });
      const offset = tx.indexOf(identity.pubkey + "0040") + identity.pubkey.length + 4;
      const sig = Buffer.from(tx.slice(offset, offset + 128), "hex");
      assert.equal(tx, evmTxHex(await signEVMTx(draft, () => sig)));
      assert.equal(await vtxoId({ ...draft, signature: sig }, 0), createHash("sha256").update(Buffer.from(txHash(tx) + "00000000", "hex")).digest("hex"));
      hash = txHash(tx);
      return { json: checkTx(hash) };
    }
    if (url.pathname === "/tachi_evmReceipt") {
      assert.equal(url.searchParams.get("hash"), hash);
      return { json: { ...receipt(hash!, { deploy: true }), gas_limit: 1_000_000, gas_used: 985_546, fee_sats: 986 } };
    }
    return commonFunding(request, 1_000);
  });
  const signer = new TachiSigner(new TachiRpc(rpcUrl), testKey, { pollMs: 1 });
  const result = await signer.send({ data: initCode });
  assert.equal(result.status, "success");
  assert.equal(result.gasUsed, 985_546n);
  assert.equal(result.feeSats, 986);
  assert.equal(result.contractAddress, hook);
});

test("simulation failures, insufficient sats, CheckTx rejection and execution reverts fail separately", async (t) => {
  let outcome = "simulation";
  let sent = 0;
  let receiptReads = 0;
  const { rpcUrl } = await fake(t, (request) => {
    const { url, body } = request;
    if (url.pathname === "/tachi_evmCall") return {
      json: outcome === "simulation"
        ? { status: 0, gas_used: 21_187, logs: [], error: "execution reverted" }
        : { status: 1, gas_used: 60_000, logs: [] },
    };
    if (url.pathname === "/tachi_txBroadcastSync") {
      sent++;
      return { json: checkTx(txHash(String(body?.tx)), outcome === "check" ? 9 : 0) };
    }
    if (url.pathname === "/tachi_evmReceipt") {
      receiptReads++;
      return { json: receipt(url.searchParams.get("hash")!, { status: 0 }) };
    }
    return commonFunding(request, outcome === "funding" ? 74 : 75);
  });
  const client = clientFor(rpcUrl, testKey);
  await assert.rejects(client.placeBid(42n, 20n), /simulation failed/);
  outcome = "funding";
  await assert.rejects(client.placeBid(42n, 20n), /needs 75 spendable sats/);
  assert.equal(sent, 0);
  outcome = "check";
  await assert.rejects(client.placeBid(42n, 20n), /CheckTx 9/);
  assert.equal(receiptReads, 0);
  outcome = "receipt";
  await assert.rejects(client.placeBid(42n, 20n), /Transaction 0x[0-9a-f]{64} reverted/);
  assert.equal(receiptReads, 1);
});

test("an unknown broadcast blocks another send until the same hash has a receipt", async (t) => {
  let broadcasts = 0;
  let found = false;
  let hash: string | undefined;
  const { rpcUrl } = await fake(t, (request) => {
    const { url, body } = request;
    if (url.pathname === "/tachi_evmCall") return { json: { status: 1, gas_used: 60_000, logs: [] } };
    if (url.pathname === "/tachi_txBroadcastSync") {
      hash = txHash(String(body?.tx));
      if (++broadcasts === 1) return { status: 502, text: "lost upstream response" };
      return { json: checkTx(hash) };
    }
    if (url.pathname === "/tachi_evmReceipt") {
      assert.equal(url.searchParams.get("hash"), hash);
      if (!found) return { status: 400, text: "no evm receipt for tx\n" };
      return { json: receipt(hash!) };
    }
    return commonFunding(request, 100, found ? 8 : 7);
  });
  const signer = new TachiSigner(new TachiRpc(rpcUrl), testKey, { pollMs: 1, timeoutMs: 15 });
  await assert.rejects(signer.send({ to: core, data: "0x" }), /broadcast outcome is unknown/);
  await assert.rejects(signer.send({ to: core, data: "0x" }), /still pending/);
  assert.equal(broadcasts, 1);
  found = true;
  assert.equal((await signer.send({ to: core, data: "0x" })).status, "success");
  assert.equal(broadcasts, 2);
});

test("board RPC supports ordinary HTTP viem reads and rejects writes", async (t) => {
  const { rpcUrl, requests } = await fake(t, ({ url }) => {
    assert.equal(url.pathname, "/tachi_evmCall");
    return { json: { status: 1, gas_used: 23_466, return_data: `0x${"0".repeat(63)}1`, logs: [] } };
  });
  const server = createBoardRpc(rpcUrl, BigInt(height));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const bridgeUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const reader = createPublicClient({ transport: http(bridgeUrl) });
  assert.equal(await reader.readContract({ abi: countAbi, address: core, functionName: "count" }), 1n);
  const response = await fetch(bridgeUrl, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: "https://board.example" },
    body: JSON.stringify({ jsonrpc: "2.0", method: "eth_sendRawTransaction", id: 7, params: ["0x1234"] }),
  });
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
  assert.deepEqual(await response.json(), {
    jsonrpc: "2.0", id: 7, error: { code: -32601, message: "Unsupported Tachi read method eth_sendRawTransaction" },
  });
  assert.equal(requests.length, 1);
});

test("evaluator starts through the preload and waits for the reveal using the Tachi clock", { timeout: 10_000 }, async (t) => {
  const chainTime = 1_700_000_000;
  let signalMarketRead: () => void;
  const marketRead = new Promise<void>((resolve) => { signalMarketRead = resolve; });
  const { rpcUrl, requests } = await fake(t, ({ url, body }) => {
    switch (url.pathname) {
      case "/tachi_listBlocks": return { json: { blocks: [{ height, hash: blockHash, time: chainTime }] } };
      case "/tachi_evmLogs": return {
        json: { logs: [{ ...createdLog, tx_hash: logTx, height, tx_index: 0 }], scanned_to: height, truncated: false },
      };
      case "/tachi_evmCall": {
        if (body?.to === core) return { json: {
          status: 1, gas_used: 23_466, logs: [], return_data: encodeFunctionResult({
            abi: erc8183Abi, functionName: "getJob", result: { ...job, evaluator: identity.address, status: 2 },
          }),
        } };
        assert.deepEqual(body, { to: hook, data: encodeFunctionData({ abi: payOnPassHookAbi, functionName: "getMarket", args: [42n] }) });
        const return_data = encodeFunctionResult({ abi: payOnPassHookAbi, functionName: "getMarket", result: {
          bestBid: 25n, maxBudget: 50n, bestBidder: evaluator, bidDeadline: BigInt(chainTime - 1),
          revealWindow: 60n, awarded: true, opened: true, submittedAt: BigInt(chainTime),
          revealed: false, hiddenCommit: zeroHash, hiddenTestsHash: zeroHash, packageHash: zeroHash,
        } });
        signalMarketRead();
        return { json: { status: 1, gas_used: 23_466, return_data, logs: [] } };
      }
      default: throw new Error(`Unexpected evaluator request ${url.pathname}`);
    }
  });
  const preload = fileURLToPath(new URL("../preload.mjs", import.meta.url));
  const service = fileURLToPath(new URL("../../../packages/evaluator/dist/service.js", import.meta.url));
  const child = spawn(process.execPath, ["--import", preload, service], { env: {
    ...process.env, NODE_OPTIONS: "", AEM_RPC_URL: rpcUrl, AEM_CHAIN_ID: String(TACHI_CHAIN_ID),
    AEM_CORE_ADDRESS: core, AEM_HOOK_ADDRESS: hook, AEM_FROM_BLOCK: String(height), AEM_POLL_MS: "60000",
    EVALUATOR_PRIVATE_KEY: `0x${testKey}`, TACHI_PRIVATE_KEY: testKey,
  } });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
  const closed = new Promise<number | null>((resolve) => child.once("close", resolve));
  t.after(() => { child.kill(); });
  await Promise.race([marketRead, closed.then(() => assert.fail(stderr || "Evaluator exited before reaching the market"))]);
  // Let the service consume the HTTP response and make its deadline decision.
  await new Promise((resolve) => setTimeout(resolve, 100));
  child.kill("SIGTERM");
  assert.equal(await closed, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(requests.map(({ url }) => url.pathname), [
    "/tachi_listBlocks", "/tachi_evmLogs", "/tachi_evmCall", "/tachi_evmCall",
  ]);
});
