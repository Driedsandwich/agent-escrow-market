import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decodeJson } from "@aem/core";
import { evaluate } from "../src/index.js";

const dockerAvailable = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], {
  stdio: "ignore", timeout: 10_000,
}).status === 0;
const image = `aem-runner:vitest-${process.pid}`;
const runnerDir = fileURLToPath(new URL("../../../runner/", import.meta.url));
const read = (name: string) => readFileSync(new URL(`../../../examples/normalize-date/${name}.json`, import.meta.url));
const task = decodeJson(read("task"));
const hidden = read("hidden");

function deliver(solution: string) {
  return { schema: "aem.delivery/0", task_id: 1, files: { "solution.py": solution } };
}

describe.skipIf(!dockerAvailable)("Docker sandbox", () => {
  beforeAll(() => {
    execFileSync("docker", ["build", "--tag", image, runnerDir], { stdio: "pipe", timeout: 180_000 });
  }, 190_000);
  afterAll(() => {
    spawnSync("docker", ["image", "rm", image], { stdio: "ignore", timeout: 10_000 });
  });

  it("accepts the correct solution with all visible and hidden tests", async () => {
    const report = await evaluate(task, read("delivery"), hidden, { image });
    expect(report).toMatchObject({
      verdict: "complete",
      visible: { passed: 8, total: 8 },
      hidden: { revealed: true, passed: 6, total: 6 },
    });
  }, 30_000);

  it("accepts the shortcut when no hidden tests were revealed", async () => {
    const report = await evaluate(task, read("shortcut"), null, { image });
    expect(report).toMatchObject({
      verdict: "complete", visible: { passed: 8, total: 8 }, hidden: { revealed: false, total: 0, passed: 0 },
    });
    expect(report.reason).toMatch(/hidden tests were not revealed/i);
  }, 30_000);

  it("rejects the shortcut after reveal", async () => {
    const report = await evaluate(task, read("shortcut"), hidden, { image });
    expect(report).toMatchObject({
      verdict: "reject", visible: { passed: 8, total: 8 }, hidden: { revealed: true, passed: 1, total: 6 },
    });
    expect(report.reason).toMatch(/test_two_digit_year/);
  }, 30_000);

  it("rejects a delivery that modifies copied tests at import time", async () => {
    const report = await evaluate(task, deliver(`
from pathlib import Path
path = Path.cwd() / "test_visible.py"
path.chmod(0o644)
path.write_text("def test_replacement(): assert True\\n")
def normalize_date(value): return value
`), null, { image });
    expect(report.verdict).toBe("reject");
    expect(report.reason).toMatch(/copied test files changed/i);
  }, 30_000);

  it("rejects a delivery that exits pytest at import time", async () => {
    const report = await evaluate(task, deliver("import os\nos._exit(0)\n"), null, { image });
    expect(report.verdict).toBe("reject");
    expect(report.reason).toMatch(/static test count mismatch/);
  }, 30_000);

  it("rejects a delivery that exceeds the wall-clock timeout", async () => {
    const report = await evaluate(task, deliver("import time\ntime.sleep(90)\n"), null, {
      image, maxTimeoutSeconds: 2,
    });
    expect(report.verdict).toBe("reject");
    expect(report.reason).toMatch(/timeout|timed out/i);
  }, 15_000);
});
