import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { decodeJson, hashBytes } from "@aem/core";
import { evaluate } from "../src/evaluate.js";
import { runSandbox } from "../src/sandbox.js";

vi.mock("../src/sandbox.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/sandbox.js")>(),
  runSandbox: vi.fn(),
}));

const read = (name: string) => readFileSync(new URL(`../../../examples/normalize-date/${name}.json`, import.meta.url));
const task = decodeJson(read("task"));
const delivery = read("delivery");

describe("evaluation without Docker", () => {
  it("rejects malformed JSON and preserves the hash of the published bytes", async () => {
    const invalid = new TextEncoder().encode("{not a delivery}");
    const report = await evaluate(task, invalid, null, { taskId: 24 });
    expect(report).toMatchObject({
      task_id: 24, delivery_hash: hashBytes(invalid), delivery_valid: false, verdict: "reject",
    });
    expect(runSandbox).not.toHaveBeenCalled();
  });

  it("checks the commitment when the CLI loads a reveal with a salt", async () => {
    const hidden = JSON.parse(read("hidden").toString("utf8"));
    hidden.files["test_hidden.py"] += "\n# changed";
    await expect(evaluate(task, delivery, new TextEncoder().encode(JSON.stringify(hidden)))).rejects
      .toThrow(/commitment/);
  });

  it("rejects a static count mismatch even when every reported test passed", async () => {
    vi.mocked(runSandbox).mockResolvedValueOnce({
      problem: null,
      files: {
        "test_visible.py": {
          passed: 7, total: 7, collected: 7, static_total: 8,
          failed: 0, errors: 0, failed_node_ids: [], problem: null,
        },
      },
    });
    const report = await evaluate(task, delivery);
    expect(report).toMatchObject({ verdict: "reject", visible: { passed: 7, total: 8 } });
    expect(report.reason).toMatch(/static test count mismatch/);
  });
});
