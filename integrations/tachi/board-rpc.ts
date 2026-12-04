import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { ReadRpcError, SIGNET_RPC_URL, TachiRpc, createTachiReadRpc, integer } from "./rpc.js";

export function createBoardRpc(rpcUrl: string, fromBlock: bigint) {
  const read = createTachiReadRpc(new TachiRpc(rpcUrl), fromBlock);
  return createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") { res.writeHead(204).end(); return; }
    if (req.method !== "POST" || req.url !== "/") { res.writeHead(404).end(); return; }

    res.setHeader("Content-Type", "application/json");
    let id: string | number | null = null;
    try {
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of req as AsyncIterable<Buffer>) {
        bytes += chunk.length;
        if (bytes > 65_536) { res.writeHead(413).end(); return; }
        chunks.push(chunk);
      }

      let query;
      try {
        query = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        throw new ReadRpcError(-32700, "Parse error");
      }
      if (!query || query.jsonrpc !== "2.0" || typeof query.method !== "string" ||
          (query.id !== null && typeof query.id !== "number" && typeof query.id !== "string") ||
          (query.params !== undefined && !Array.isArray(query.params))) {
        throw new ReadRpcError(-32600, "Invalid JSON-RPC request");
      }
      id = query.id;
      const result = await read.request(query);
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    } catch (error) {
      const rpcError = error instanceof ReadRpcError
        ? { code: error.code, message: error.message, data: error.data }
        : { code: -32000, message: error instanceof Error ? error.message : "Tachi read failed" };
      res.end(JSON.stringify({ jsonrpc: "2.0", id, error: rpcError }));
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const server = createBoardRpc(process.env.AEM_RPC_URL ?? SIGNET_RPC_URL, BigInt(process.env.AEM_FROM_BLOCK ?? "0"));
  const port = integer(process.env.TACHI_BOARD_PORT ?? "8546", "TACHI_BOARD_PORT");
  server.listen(port, process.env.TACHI_BOARD_HOST ?? "127.0.0.1", () => console.log("Tachi board RPC listening", server.address()));
}
