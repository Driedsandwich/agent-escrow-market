import { EVM_CHAIN_ID, MAX_GAS_PER_EVM_CALL } from "@tachibtc/tachi-sdk-ts";
import { isAddress, isHex, numberToHex } from "viem";
import type { Address, Hex } from "viem";
import type { EVMCallRequest, EVMCallResult } from "@tachibtc/tachi-sdk-ts";

export const SIGNET_RPC_URL = "https://rpc-signet.tachibtc.com";
export const TACHI_CHAIN_ID = Number(EVM_CHAIN_ID);
export const GAS_CAP = Number(MAX_GAS_PER_EVM_CALL);

export class TachiHttpError extends Error {
  constructor(readonly path: string, readonly status: number, readonly detail: string) {
    super(`${path}: HTTP ${status}${detail ? ` (${detail})` : ""}`);
  }
}

export class TachiRpc {
  private readonly origin: string;

  constructor(baseUrl: string) {
    const url = new URL(baseUrl);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if ((url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
        url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("Use an HTTPS Tachi RPC origin or a loopback HTTP origin");
    }
    this.origin = url.origin;
  }

  async get<T>(path: string, query: Record<string, string> = {}) {
    return this.request<T>(path, query);
  }

  async post<T>(path: string, body: object) {
    return this.request<T>(path, {}, body);
  }

  async call(body: EVMCallRequest) {
    return this.post<EVMCallResult>("/tachi_evmCall", body);
  }

  private async request<T>(path: string, query: Record<string, string>, body?: object) {
    const url = new URL(path, this.origin);
    url.search = new URLSearchParams(query).toString();
    const res = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
      cache: "no-store",
    });
    if (!res.ok) throw new TachiHttpError(path, res.status, (await res.text()).trim().slice(0, 200));
    return { body: await res.json() as T, height: res.headers.get("X-Tachi-Height") };
  }
}

export function integer(value: unknown, field: string): number {
  const parsed = typeof value === "string" && /^(?:[0-9]+|0x[0-9a-f]+)$/i.test(value) ? Number(value) : value;
  if (typeof parsed !== "number" || !Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid ${field}`);
  }
  return parsed;
}

export function address(value: unknown): Address {
  if (typeof value !== "string" || !isAddress(value, { strict: false })) throw new Error("Invalid EVM address");
  return value.toLowerCase() as Address;
}

export function hex(value: unknown, bytes?: number): Hex {
  if (typeof value !== "string") throw new Error("Invalid hex data");
  const digits = value.replace(/^0x/i, "");
  if (digits.length % 2 || (bytes !== undefined && digits.length !== bytes * 2) ||
      !isHex(`0x${digits}`, { strict: true })) throw new Error("Invalid hex data");
  return `0x${digits.toLowerCase()}`;
}

type Block = { height: number; hash: string; time: number; prev_hash?: string };
type IndexedLog = { height: number; tx_hash: string; tx_index: number; log_index: number;
  address: string; topics: string[]; data: string };
type LogPage = { logs: IndexedLog[]; scanned_to: number; truncated: boolean };
type CallParams = { to: unknown; from?: unknown; data?: unknown; value?: unknown; gas?: unknown };
type LogParams = { fromBlock?: unknown; toBlock?: unknown; address?: unknown; topics?: unknown[]; blockHash?: unknown };

function formatBlock(block: Block) {
  return {
    number: numberToHex(integer(block.height, "block height")),
    hash: hex(block.hash, 32),
    timestamp: numberToHex(integer(block.time, "block time")),
    parentHash: block.prev_hash ? hex(block.prev_hash, 32) : undefined,
  };
}

export class ReadRpcError extends Error {
  constructor(readonly code: number, message: string, readonly data?: Hex) {
    super(message);
  }
}

export function createTachiReadRpc(rpc: TachiRpc, deploymentBlock: bigint) {
  const firstHeight = integer(deploymentBlock.toString(), "deployment block");
  if (firstHeight < 1) throw new Error("Tachi requires the deployment block for log scans");

  async function latest() {
    const { body } = await rpc.get<{ blocks: Block[] }>("/tachi_listBlocks", { page_size: "1" });
    const block = body.blocks[0];
    if (!block) throw new Error("Tachi returned no committed block");
    return block;
  }

  async function getLogs(filter: LogParams) {
    if (filter.blockHash !== undefined || filter.topics?.length && filter.topics.length > 4) {
      throw new ReadRpcError(-32602, "Use a Tachi height range and up to four event topics");
    }
    const query: Record<string, string> = {};
    if (filter.address !== undefined) query.address = address(filter.address);
    filter.topics?.forEach((topic, index) => {
      if (topic !== null) query[`topic${index}`] = hex(topic, 32);
    });
    const fromBlock = filter.fromBlock ?? firstHeight;
    const toBlock = filter.toBlock ?? "latest";
    const tip = fromBlock === "latest" || toBlock === "latest" ? (await latest()).height : undefined;
    const start = integer(fromBlock === "latest" ? tip : fromBlock, "first log block");
    const end = integer(toBlock === "latest" ? tip : toBlock, "last log block");
    const logs: IndexedLog[] = [];
    for (let from = Math.max(firstHeight, start); from <= end;) {
      const to = Math.min(end, from + 1_999);
      const { body } = await rpc.get<LogPage>("/tachi_evmLogs", {
        ...query, from_height: String(from), to_height: String(to),
      });
      const scannedTo = integer(body.scanned_to, "last scanned log block");
      if (scannedTo < from || scannedTo > to || (!body.truncated && scannedTo !== to) ||
          body.logs.some((log) => log.height < from || log.height > scannedTo)) {
        throw new Error("Tachi returned an incomplete or invalid log range");
      }
      logs.push(...body.logs);
      from = scannedTo + 1;
    }
    return logs.sort((a, b) => a.height - b.height || a.tx_index - b.tx_index || a.log_index - b.log_index)
      .map((log) => ({
        address: address(log.address), data: hex(log.data), topics: log.topics.map((topic) => hex(topic, 32)),
        blockNumber: numberToHex(integer(log.height, "log block height")),
        transactionHash: hex(log.tx_hash, 32),
        transactionIndex: numberToHex(integer(log.tx_index, "transaction index")),
        logIndex: numberToHex(integer(log.log_index, "log index")),
        removed: false,
      }));
  }

  return {
    async request({ method, params = [] }: { method: string; params?: readonly unknown[] }): Promise<unknown> {
      switch (method) {
        case "eth_chainId": return numberToHex(TACHI_CHAIN_ID);
        case "eth_blockNumber": return formatBlock(await latest()).number;
        case "eth_getBlockByNumber": {
          const selector = params[0] ?? "latest";
          if (selector === "latest") return formatBlock(await latest());
          const height = integer(selector, "block height");
          const { body } = await rpc.get<Block>("/tachi_getBlockHeader", { height: String(height) });
          if (body.height !== height) throw new Error("Tachi returned a different block height");
          return formatBlock(body);
        }
        case "eth_getLogs": return getLogs((params[0] ?? {}) as LogParams);
        case "eth_getCode": {
          if (params[1] !== undefined && params[1] !== "latest") {
            throw new ReadRpcError(-32602, "Tachi bytecode queries require latest");
          }
          const { body } = await rpc.get<{ code: string }>("/tachi_evmCode", { address: address(params[0]) });
          return hex(body.code);
        }
        case "eth_call": {
          const call = params[0] as CallParams;
          const selector = params[1] ?? "latest";
          const expectedHeight = selector === "latest" ? undefined : integer(selector, "call block height");
          if (call.value !== undefined && integer(call.value, "call value") !== 0) {
            throw new ReadRpcError(-32602, "Tachi EVM calls require zero native value");
          }
          const { body, height } = await rpc.call({
            ...(call.from === undefined ? {} : { from: address(call.from) }),
            to: address(call.to),
            data: hex(call.data ?? "0x"),
            ...(call.gas === undefined ? {} : { gas: integer(call.gas, "call gas") }),
          });
          if (expectedHeight !== undefined && (height === null || integer(height, "committed height") !== expectedHeight)) {
            throw new ReadRpcError(-32000, `Tachi call snapshot moved from ${expectedHeight} to ${height ?? "unknown"}; retry with the latest block`);
          }
          if (body.status !== 1) throw new ReadRpcError(3, body.error ?? "Tachi EVM call reverted", hex(body.return_data ?? "0x"));
          return hex(body.return_data ?? "0x");
        }
        default: throw new ReadRpcError(-32601, `Unsupported Tachi read method ${method}`);
      }
    },
  };
}
