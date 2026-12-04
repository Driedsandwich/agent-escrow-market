import { registerMarketDriver } from "../../packages/core/dist/index.js";
import { createTachiDriver } from "./driver.js";
import { TACHI_CHAIN_ID } from "./rpc.js";

registerMarketDriver(TACHI_CHAIN_ID, ({ account, rpcUrl, fromBlock }) => {
  if (fromBlock === undefined) throw new Error("Set AEM_FROM_BLOCK to the AgenticCommerce deployment height");
  const privateKey = account ? process.env.TACHI_PRIVATE_KEY : undefined;
  if (account && !privateKey) throw new Error("Missing TACHI_PRIVATE_KEY");
  return createTachiDriver({
    rpcUrl, fromBlock, privateKey, expectedAddress: typeof account === "string" ? account : account?.address,
  });
});
