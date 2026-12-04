import { setTimeout as delay } from "node:timers/promises";
import {
  MIN_GAS_PRICE, buildCallTx, buildDeployTx, evmTxHash, evmTxHex, maxGasFeeSats, signEVMTx,
} from "@tachibtc/tachi-sdk-ts";
import type { AddressVTXOsResponse, EVMReceipt } from "@tachibtc/tachi-sdk-ts";
import { createPublicClient, custom, isAddressEqual } from "viem";
import type { Address, Hex } from "viem";
import type { MarketDriver, MarketReceipt } from "../../packages/core/dist/index.js";
import { tachiIdentity } from "./identity.js";
import { GAS_CAP, TachiHttpError, TachiRpc, address, createTachiReadRpc, hex, integer } from "./rpc.js";

type Transaction = { to?: Address; data: Hex };
type RawReceipt = Omit<EVMReceipt, "logs"> & {
  height: number; tx_hash: string; tx_index: number; fee_sats: number;
  logs: (EVMReceipt["logs"][number] & { log_index: number })[];
};
type CheckTx = { result?: { code: number; log?: string } };
type ReceiptWait = { pollMs?: number; timeoutMs?: number };

function nextNonce(value: unknown): bigint {
  if (typeof value === "string" && /^[0-9]+$/.test(value)) return BigInt(value);
  return BigInt(integer(value, "Tachi nonce"));
}

function toMarketReceipt(receipt: RawReceipt): MarketReceipt {
  if (receipt.status !== 0 && receipt.status !== 1) throw new Error("Invalid Tachi receipt status");
  const transactionHash = hex(receipt.tx_hash, 32);
  const blockNumber = BigInt(integer(receipt.height, "receipt height"));
  return {
    status: receipt.status === 1 ? "success" : "reverted",
    transactionHash,
    blockNumber,
    gasUsed: BigInt(integer(receipt.gas_used, "gas used")),
    contractAddress: receipt.contract_address ? address(receipt.contract_address) : null,
    logs: (receipt.logs ?? []).map((log) => {
      const topics = log.topics.map((topic) => hex(topic, 32));
      return {
        address: address(log.address), data: hex(log.data), topics: topics as MarketReceipt["logs"][number]["topics"],
        blockHash: null, blockNumber, transactionHash, transactionIndex: integer(receipt.tx_index, "transaction index"),
        logIndex: integer(log.log_index, "log index"), removed: false,
      };
    }),
  };
}

export class TachiSigner {
  readonly address: Address;
  private readonly identity: ReturnType<typeof tachiIdentity>;
  private tail = Promise.resolve();
  private pendingHash?: string;

  constructor(private readonly rpc: TachiRpc, key: string, private readonly wait: ReceiptWait = {}) {
    this.identity = tachiIdentity(key);
    this.address = this.identity.address;
  }

  send(request: Transaction) {
    const operation = this.tail.then(() => this.sendNext(request));
    this.tail = operation.then(() => {}, () => {});
    return operation;
  }

  private async sendNext({ to, data }: Transaction) {
    if (this.pendingHash) {
      await this.waitForReceipt(this.pendingHash);
      this.pendingHash = undefined;
    }

    const from = this.address;
    const { body: simulated } = await this.rpc.call({ from, to, data, gas: GAS_CAP });
    if (simulated.status !== 1) throw new Error(`Tachi simulation failed: ${simulated.error ?? "execution failed"}`);
    const gasUsed = integer(simulated.gas_used, "simulated gas");
    if (gasUsed === 0 || gasUsed > GAS_CAP) throw new Error("Invalid Tachi simulated gas");
    const gasLimit = BigInt(Math.min(GAS_CAP, Math.ceil(gasUsed * 1.25)));
    const gasPrice = MIN_GAS_PRICE;
    const maxFee = maxGasFeeSats({ gasLimit, gasPrice });

    const pubKey = this.identity.pubkey;
    const [{ body: nonce }, { body: coins }] = await Promise.all([
      this.rpc.get<{ nonce: number | string }>("/tachi_nonce", { address: pubKey }),
      this.rpc.get<AddressVTXOsResponse>("/tachi_addressVtxos", { address: pubKey }),
    ]);
    const spendable = (coins.vtxos ?? []).filter((coin) => !coin.spent && !coin.locked)
      .sort((a, b) => b.amount - a.amount);
    const inputs: string[] = [];
    let total = 0n;
    for (const coin of spendable) {
      inputs.push(hex(coin.id, 32));
      total += BigInt(integer(coin.amount, "VTXO amount"));
      if (total >= maxFee) break;
    }
    if (total < maxFee) throw new Error(`Tachi account needs ${maxFee} spendable sats for this transaction, has ${total}`);
    const change = total - maxFee;
    const common = {
      pubKey, inputs, nonce: nextNonce(nonce.nonce), gasLimit, gasPrice,
      outputs: change === 0n ? [] : [{ owner: pubKey, amount: change }],
    };
    const tx = to ? buildCallTx({ ...common, to, data }) : buildDeployTx({ ...common, initCode: data });
    const signed = await signEVMTx(tx, this.identity.sign);
    const hash = await evmTxHash(signed);

    this.pendingHash = hash;
    try {
      const { body } = await this.rpc.post<CheckTx>("/tachi_txBroadcastSync", { tx: evmTxHex(signed) });
      if (!body.result || !Number.isInteger(body.result.code)) throw new Error("Invalid CheckTx response");
      if (body.result.code !== 0) {
        this.pendingHash = undefined;
        throw new Error(`Tachi rejected ${hash} (CheckTx ${body.result.code}): ${body.result.log ?? ""}`);
      }
    } catch (cause) {
      if (!this.pendingHash) throw cause;
      throw new Error(`Tachi broadcast outcome is unknown for ${hash}`, { cause });
    }

    const raw = await this.waitForReceipt(hash);
    this.pendingHash = undefined;
    return { ...toMarketReceipt(raw), feeSats: integer(raw.fee_sats, "receipt fee"), error: raw.error };
  }

  private async waitForReceipt(hash: string): Promise<RawReceipt> {
    const deadline = Date.now() + (this.wait.timeoutMs ?? 60_000);
    do {
      try {
        const { body } = await this.rpc.get<RawReceipt>("/tachi_evmReceipt", { hash });
        if (hex(body.tx_hash, 32) !== hex(hash, 32)) throw new Error("Tachi returned a different transaction receipt");
        return body;
      } catch (cause) {
        // Signet currently returns HTTP 400 for a well-formed hash without a receipt.
        if (!(cause instanceof TachiHttpError) ||
            (cause.status !== 404 && !(cause.status === 400 && cause.detail === "no evm receipt for tx"))) {
          throw new Error(`Could not read Tachi receipt for ${hash}`, { cause });
        }
      }
      await delay(this.wait.pollMs ?? 1_000);
    } while (Date.now() < deadline);
    throw new Error(`Tachi receipt for ${hash} is still pending; check its finality before retrying`);
  }
}

export function createTachiDriver(options: {
  rpcUrl: string; fromBlock: bigint; privateKey?: string; expectedAddress?: Address; wait?: ReceiptWait;
}): MarketDriver {
  const rpc = new TachiRpc(options.rpcUrl);
  const publicClient = createPublicClient({
    transport: custom(createTachiReadRpc(rpc, options.fromBlock), { retryCount: 0 }),
  });
  if (!options.privateKey) return { publicClient };
  const signer = new TachiSigner(rpc, options.privateKey, options.wait);
  if (options.expectedAddress && !isAddressEqual(options.expectedAddress, signer.address)) {
    throw new Error("The application's signing account must match the Tachi EVM address; use the same even-Y key");
  }
  return { publicClient, accountAddress: signer.address, send: (request) => signer.send(request) };
}
