import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseConfig } from "../board/src/data.ts";
import { createLiveSource } from "../board/src/live.ts";

const defaultConfig = fileURLToPath(new URL("../board/public/config.json", import.meta.url));
const defaultOutput = fileURLToPath(new URL("../board/public/snapshot.json", import.meta.url));

async function main() {
  const [configPath = defaultConfig, outputPath = defaultOutput, ...extra] = process.argv.slice(2);
  if (extra.length) throw new Error("Usage: pnpm --filter @aem/board snapshot [config.json] [snapshot.json]");
  const config = parseConfig(JSON.parse(await readFile(configPath, "utf8")));
  if (config.mode !== "live") throw new Error('Snapshot capture needs a config file with "mode": "live".');

  const snapshot = await createLiveSource(config).read();
  const output = resolve(outputPath);
  const temporary = `${output}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, { flag: "wx" });
    await rename(temporary, output);
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(`Wrote ${snapshot.jobs.length} jobs from chain ${snapshot.chainId} to ${output}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
