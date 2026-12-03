#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { canonicalBytes, decodeJson } from "@aem/core";
import { evaluate } from "./index.js";

async function main() {
  const { values } = parseArgs({
    options: {
      task: { type: "string" },
      delivery: { type: "string" },
      hidden: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log("aem-evaluate --task task.json --delivery delivery.json [--hidden hidden.json]");
    return;
  }
  if (!values.task || !values.delivery) throw new Error("Both --task and --delivery are required");
  const [task, delivery, hidden] = await Promise.all([
    readFile(values.task),
    readFile(values.delivery),
    values.hidden ? readFile(values.hidden) : null,
  ]);
  const report = await evaluate(decodeJson(task), delivery, hidden, { image: process.env.AEM_RUNNER_IMAGE });
  console.log(new TextDecoder().decode(canonicalBytes(report)));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Evaluation failed");
  process.exitCode = 1;
});
