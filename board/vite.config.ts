import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

function readMcpSnippet(): string | null {
  const readme = new URL("../packages/mcp/README.md", import.meta.url);
  let markdown: string;
  try {
    markdown = readFileSync(readme, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let toml: string | null = null;
  for (const match of markdown.matchAll(/^[ \t]*```(jsonc?|toml)?[^\S\r\n]*\r?\n([\s\S]*?)^[ \t]*```[ \t]*$/gm)) {
    const snippet = match[2]?.trim();
    if (!snippet) continue;
    if (/^\s*\[mcp_servers\./m.test(snippet)) toml ??= snippet;
    if (/"(?:mcpServers|servers)"\s*:\s*\{/.test(snippet)) return snippet;
  }
  return toml;
}

export default defineConfig({
  base: "./",
  define: { __MCP_README_SNIPPET__: JSON.stringify(readMcpSnippet()) },
});
