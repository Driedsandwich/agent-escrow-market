import { readFile, rename, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { encodeDeployData } from "viem";
import type { Abi, Address, Hex } from "viem";
import { TachiSigner } from "./driver.js";
import { SIGNET_RPC_URL, TACHI_CHAIN_ID, TachiRpc, hex } from "./rpc.js";

const names = ["TestUSD", "AgenticCommerce", "PayOnPassHook"] as const;
type ContractName = typeof names[number];
type Artifact = { abi: Abi; bytecode: { object: string } };
type Deployment = { address: Address; height: number; gasUsed: number; feeSats: number; transactionHash: Hex };

async function main() {
  const key = process.env.TACHI_PRIVATE_KEY;
  delete process.env.TACHI_PRIVATE_KEY;
  if (!key) throw new Error("Missing TACHI_PRIVATE_KEY");
  const rpcUrl = process.env.AEM_RPC_URL ?? SIGNET_RPC_URL;
  const rpc = new TachiRpc(rpcUrl);
  const signer = new TachiSigner(rpc, key);
  const artifacts = await Promise.all(names.map(async (name) => {
    const path = new URL(`../../contracts/out/${name}.sol/${name}.json`, import.meta.url);
    const artifact = JSON.parse(await readFile(path, "utf8")) as Artifact;
    const bytecode = hex(artifact.bytecode.object);
    if (bytecode === "0x") throw new Error(`Missing bytecode for ${name}; run forge build`);
    return { name, abi: artifact.abi, bytecode };
  }));
  const { body: node } = await rpc.get<{
    chain_id: string; evm_chain_id: number; features: { name: string; active: boolean }[];
  }>("/tachi_nodeInfo");
  if (node.chain_id !== "tachi-signet-1" || node.evm_chain_id !== TACHI_CHAIN_ID ||
      !node.features.some((entry) => entry.name === "evm" && entry.active)) {
    throw new Error("Expected a Tachi Signet node with an active EVM");
  }

  const file = new URL("./deployment.json", import.meta.url);
  const temp = new URL(`./deployment.json.${process.pid}.tmp`, import.meta.url);
  const manifest = {
    network: node.chain_id,
    chainId: TACHI_CHAIN_ID,
    rpcUrl,
    deployer: signer.address,
    complete: false,
    contracts: {} as Partial<Record<ContractName, Deployment>>,
  };
  const serialize = () => JSON.stringify(manifest, null, 2) + "\n";
  // Reserve the path before any writes to the chain. Each mined address is checkpointed.
  await writeFile(file, serialize(), { flag: "wx" });
  let dependency: Address | undefined;
  for (const { name, abi, bytecode } of artifacts) {
    const data = encodeDeployData({ abi, bytecode, args: dependency ? [dependency] : [] });
    const receipt = await signer.send({ data });
    if (receipt.status !== "success" || !receipt.contractAddress) {
      throw new Error(`${name} deployment failed (${receipt.transactionHash}): ${receipt.error ?? "no contract address"}`);
    }
    dependency = receipt.contractAddress;
    manifest.contracts[name] = {
      address: dependency, height: Number(receipt.blockNumber), gasUsed: Number(receipt.gasUsed),
      feeSats: receipt.feeSats, transactionHash: receipt.transactionHash,
    };
    manifest.complete = name === "PayOnPassHook";
    console.log(`${name} ${dependency} used ${receipt.gasUsed} gas (${receipt.feeSats} sats) at height ${receipt.blockNumber}`);
    await writeFile(temp, serialize());
    await rename(temp, file);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Tachi deployment failed");
    process.exitCode = 1;
  });
}
