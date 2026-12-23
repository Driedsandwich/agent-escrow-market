import { getAddress, isAddress, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  bytes32Schema, canonicalBytes, hiddenTestsCommitment, hiddenTestsSchema, taskDraftSchema, taskSchema,
} from "./artifacts.js";
import { MarketClient } from "./market.js";

export function marketClientFromEnv(env = process.env) {
  const { AEM_RPC_URL, AEM_CHAIN_ID, AEM_CORE_ADDRESS, AEM_HOOK_ADDRESS, AEM_FROM_BLOCK, AEM_AGENT_PRIVATE_KEY } = env;
  if (!AEM_RPC_URL || !/^https?:\/\//i.test(AEM_RPC_URL)) throw new Error("Missing or invalid AEM_RPC_URL");
  const chainId = Number(AEM_CHAIN_ID);
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error("Missing or invalid AEM_CHAIN_ID");
  if (!AEM_CORE_ADDRESS || !isAddress(AEM_CORE_ADDRESS)) throw new Error("Missing or invalid AEM_CORE_ADDRESS");
  if (!AEM_HOOK_ADDRESS || !isAddress(AEM_HOOK_ADDRESS)) throw new Error("Missing or invalid AEM_HOOK_ADDRESS");
  if (AEM_FROM_BLOCK && !/^\d+$/.test(AEM_FROM_BLOCK)) throw new Error("Invalid AEM_FROM_BLOCK");

  let account;
  if (AEM_AGENT_PRIVATE_KEY) {
    try {
      account = privateKeyToAccount(bytes32Schema.parse(AEM_AGENT_PRIVATE_KEY));
    } catch {
      throw new Error("Invalid AEM_AGENT_PRIVATE_KEY");
    }
  }
  return new MarketClient({
    rpcUrl: AEM_RPC_URL, chainId, coreAddress: getAddress(AEM_CORE_ADDRESS), hookAddress: getAddress(AEM_HOOK_ADDRESS),
    fromBlock: AEM_FROM_BLOCK ? BigInt(AEM_FROM_BLOCK) : undefined, account,
  });
}

/** Seconds to keep between the end of the reveal window and expiry: the test run plus 30 seconds to settle. */
export function judgingSeconds(task: { limits: { timeout_seconds: number } }) {
  return BigInt(Math.ceil(task.limits.timeout_seconds)) + 30n;
}

export function prepareTask(taskInput: unknown, hiddenInput: unknown) {
  const draft = taskDraftSchema.parse(taskInput);
  const hidden = hiddenTestsSchema.parse(hiddenInput);
  if (Object.keys(hidden.files).some((name) => name === draft.entrypoint || Object.hasOwn(draft.visible_tests, name))) {
    throw new Error("Hidden test filenames must differ from the entrypoint and visible test filenames");
  }
  const bytes = canonicalBytes(hidden);
  if (bytes.length > 12_000) throw new Error("Hidden tests exceed the market limit of 12000 bytes");
  const salt = toHex(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  const task = taskSchema.parse({ ...draft, hidden_tests_commit: hiddenTestsCommitment(bytes, salt) });
  return { task, hidden, salt };
}
