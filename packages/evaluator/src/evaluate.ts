import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  canonicalBytes, decodeJson, hashBytes, hiddenRevealSchema,
  hiddenTestsCommitment, hiddenTestsSchema, reportSchema, taskIdSchema, taskSchema, validateDelivery,
} from "@aem/core";
import type { Report } from "@aem/core";
import type { Hex } from "viem";
import { DEFAULT_RUNNER_IMAGE, runSandbox } from "./sandbox.js";

export interface EvaluateOptions {
  taskId?: number;
  image?: string;
  maxTimeoutSeconds?: number;
  hiddenSalt?: Hex;
}

async function testHashes(dir: string, filenames: string[]) {
  return Promise.all(filenames.map(async (filename) =>
    createHash("sha256").update(await readFile(join(dir, filename))).digest("hex")));
}

export async function evaluate(
  taskInput: unknown,
  deliveryInput: unknown,
  hiddenInput: unknown = null,
  options: EvaluateOptions = {},
): Promise<Report> {
  const started = performance.now();
  const image = options.image ?? DEFAULT_RUNNER_IMAGE;
  const task = taskSchema.parse(taskInput);
  const bytes = deliveryInput instanceof Uint8Array ? deliveryInput : canonicalBytes(deliveryInput);
  let deliveryJson: unknown;
  try {
    deliveryJson = decodeJson(bytes);
  } catch {
    // Invalid UTF-8 or JSON still has an on-chain delivery hash.
  }
  const candidate = taskIdSchema.safeParse(
    deliveryJson !== null && typeof deliveryJson === "object" && "task_id" in deliveryJson
      ? deliveryJson.task_id : undefined,
  );
  let hiddenJson: unknown = hiddenInput;
  if (hiddenInput instanceof Uint8Array) {
    try {
      hiddenJson = decodeJson(hiddenInput);
    } catch {
      hiddenJson = undefined;
    }
  }
  const wrappedHidden = hiddenRevealSchema.safeParse(hiddenJson);
  const id = taskIdSchema.parse(options.taskId ?? (
    candidate.success ? candidate.data : (wrappedHidden.success ? wrappedHidden.data.task_id : 0)
  ));
  const hiddenRevealed = hiddenInput !== null;

  const report: Report = {
    schema: "aem.report/0",
    task_id: id,
    delivery_hash: hashBytes(bytes),
    visible: { passed: 0, total: 0 },
    hidden: { revealed: hiddenRevealed, passed: 0, total: 0 },
    delivery_valid: false,
    verdict: "reject",
    reason: "Delivery is invalid",
    runner: { image, network: "none", seconds: 0 },
  };
  const finish = (reason: string) => {
    report.reason = hiddenRevealed ? reason : `${reason}. Hidden tests were not revealed. Only visible tests apply.`;
    report.runner.seconds = Math.round(performance.now() - started) / 1000;
    return reportSchema.parse(report);
  };

  let delivery;
  try {
    delivery = validateDelivery(task, deliveryJson, { taskId: id, byteLength: bytes.byteLength });
  } catch (error) {
    const message = error instanceof Error && error.name !== "ZodError" ? error.message : "Invalid delivery document";
    return finish(message);
  }
  report.delivery_valid = true;

  let hiddenFiles: Record<string, string> = {};
  if (hiddenRevealed) {
    let hiddenBytes: Uint8Array;
    let salt: Hex | undefined;
    if (wrappedHidden.success) {
      const reveal = wrappedHidden.data;
      if (reveal.task_id !== id) throw new Error("Hidden reveal task_id does not match this job");
      hiddenBytes = canonicalBytes({ schema: reveal.schema, files: reveal.files });
      salt = reveal.salt;
    } else {
      hiddenBytes = hiddenInput instanceof Uint8Array ? hiddenInput : canonicalBytes(hiddenInput);
      salt = options.hiddenSalt;
    }
    hiddenFiles = hiddenTestsSchema.parse(decodeJson(hiddenBytes)).files;
    if (salt && hiddenTestsCommitment(hiddenBytes, salt).toLowerCase() !== task.hidden_tests_commit.toLowerCase()) {
      throw new Error("Hidden tests do not match the task commitment");
    }
  }

  const visibleNames = Object.keys(task.visible_tests);
  const hiddenNames = Object.keys(hiddenFiles);
  if (hiddenNames.some((name) => Object.hasOwn(task.visible_tests, name) || name === task.entrypoint)) {
    throw new Error("Hidden test names must differ from the entrypoint and visible test names");
  }
  const filenames = [...visibleNames, ...hiddenNames];
  const maxTimeout = options.maxTimeoutSeconds ?? 120;
  if (!Number.isFinite(maxTimeout) || maxTimeout <= 0 || maxTimeout > 2_147_483) {
    throw new Error("Invalid evaluator timeout limit");
  }
  // Docker on macOS (Colima, Docker Desktop) only sees shared host folders, so allow a work root inside one.
  const workRoot = process.env.AEM_WORK_DIR ?? tmpdir();
  await mkdir(workRoot, { recursive: true });
  const work = await mkdtemp(join(workRoot, "aem-eval-"));
  try {
    const solutionDir = join(work, "solution");
    const testsDir = join(work, "tests");
    await mkdir(solutionDir);
    await mkdir(testsDir);
    await Promise.all([chmod(solutionDir, 0o755), chmod(testsDir, 0o755)]);
    const files = { ...task.visible_tests, ...hiddenFiles };
    const inputFiles = [
      [join(solutionDir, task.entrypoint), delivery.files[task.entrypoint]!],
      ...filenames.map((name) => [join(testsDir, name), files[name]!] as const),
    ] as const;
    await Promise.all(inputFiles.map(async ([path, source]) => {
      await writeFile(path, source, { flag: "wx" });
      await chmod(path, 0o444);
    }));
    const before = await testHashes(testsDir, filenames);
    let intact = false;
    let result;
    try {
      result = await runSandbox({
        image, entrypoint: task.entrypoint, solutionDir, testsDir,
        timeoutSeconds: Math.min(maxTimeout, task.limits.timeout_seconds),
      });
    } finally {
      const after = await testHashes(testsDir, filenames).catch(() => []);
      intact = before.every((hash, index) => hash === after[index]);
    }
    if (!intact) return finish("Mounted test files changed during evaluation");
    if (result.problem) return finish(result.problem);

    const failures: string[] = [];
    for (const name of filenames) {
      const file = result.files[name];
      const isHidden = Object.hasOwn(hiddenFiles, name);
      const suite = isHidden ? report.hidden : report.visible;
      if (!file) {
        failures.push(`${name}: missing test results`);
        continue;
      }
      const expected = file.static_total;
      suite.total += expected ?? file.total;
      suite.passed += Math.min(file.passed, expected ?? file.total);

      if (expected === null || expected === 0 || file.total !== expected || file.collected !== expected) {
        failures.push(`${name}: static test count mismatch (expected ${expected ?? "invalid"}, collected ${file.collected}, reported ${file.total})`);
      } else if (file.problem || file.failed > 0 || file.errors > 0) {
        const nodes = file.failed_node_ids.slice(0, 4).map((node) =>
          node.split("/").at(-1)!.replace(/[\u0000-\u001f\u007f]/gu, "?").slice(0, 100)).join(", ");
        failures.push(`${isHidden ? "Hidden" : "Visible"} tests failed in ${name}${nodes ? ` (${nodes})` : ""}`);
      }
    }
    if (Object.keys(result.files).some((name) => !Object.hasOwn(files, name))) {
      failures.push("Runner reported an unknown test file");
    }
    if (failures.length > 0) return finish(failures.join(". ").slice(0, 500));

    report.verdict = "complete";
    return finish(hiddenRevealed ? "All visible and revealed hidden tests passed" : "All visible tests passed");
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
