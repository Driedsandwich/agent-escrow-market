#!/usr/bin/env node
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { marketClientFromEnv } from "@aem/core";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpServer, createToolHandlers } from "./tools.js";

async function main() {
  const args = process.argv.slice(2);
  const port = Number(args[1]);
  if (args.length && (args.length !== 2 || args[0] !== "--http" ||
      !Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new Error("Usage: aem-mcp [--http <port>]");
  }
  const client = marketClientFromEnv();
  delete process.env.AEM_AGENT_PRIVATE_KEY;
  const tools = createToolHandlers(client, process.env.AEM_STATE_DIR || join(homedir(), ".local", "state", "aem", "mcp"));
  if (!args.length) {
    const server = createMcpServer(tools);
    await server.connect(new StdioServerTransport());
    return;
  }

  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  const http = createServer(async (req, res) => {
    if (req.url !== "/mcp") {
      res.writeHead(404).end();
      return;
    }
    const server = createMcpServer(tools);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      enableDnsRebindingProtection: true,
      allowedHosts: hosts,
      allowedOrigins: hosts.map((host) => `http://${host}`),
    });
    res.once("close", () => void server.close().catch(() => undefined));
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  http.on("error", () => {
    console.error("Could not start the AEM MCP HTTP listener.");
    process.exitCode = 1;
  });
  http.listen(port, "127.0.0.1", () => console.error(`AEM MCP listening on http://127.0.0.1:${port}/mcp`));
}

main().catch((error: unknown) => {
  const message = error instanceof Error && /^(Missing or invalid AEM_|Invalid AEM_|Usage:)/.test(error.message)
    ? error.message : "Could not start the AEM MCP server.";
  console.error(message);
  process.exitCode = 1;
});
