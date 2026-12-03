import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { taskSchema } from "@aem/core";
import { expect, it, vi } from "vitest";
import { commandSolver, shortcutSolver, solverPrompt } from "../src/solvers.js";

const task = taskSchema.parse(JSON.parse(readFileSync(new URL("../../../examples/normalize-date/task.json", import.meta.url), "utf8")));
const fixture = fileURLToPath(new URL("../../../scripts/fixture-solver.sh", import.meta.url));

it("prompts the command solver with the task and visible tests and returns the fixture source", async () => {
  const prompt = solverPrompt(task);
  expect(prompt).toContain(task.description);
  expect(prompt).toContain("Function: normalize_date");
  expect(prompt).toContain("Entrypoint: solution.py");
  expect(prompt).toContain("test_leap_day");
  expect(prompt).toContain("Print only the content");
  expect(prompt).not.toContain(task.hidden_tests_commit);
  const delivery = JSON.parse(readFileSync(new URL("../../../examples/normalize-date/delivery.json", import.meta.url), "utf8"));
  expect(await commandSolver(JSON.stringify(fixture))(task)).toBe(delivery.files["solution.py"]);
});

it("removes market signing keys from the solver environment", async () => {
  vi.stubEnv("AEM_AGENT_PRIVATE_KEY", "mock-agent-secret");
  vi.stubEnv("EVALUATOR_PRIVATE_KEY", "mock-evaluator-secret");
  try {
    const source = await commandSolver('printf "%s" "${AEM_AGENT_PRIVATE_KEY:-private} ${EVALUATOR_PRIVATE_KEY:-private}"')(task);
    expect(source).toBe("private private");
  } finally {
    vi.unstubAllEnvs();
  }
});

it.skipIf(spawnSync("python3", ["--version"], { stdio: "ignore" }).status !== 0)(
  "extracts visible inputs into a deterministic shortcut without running the test module",
  async () => {
    const input = { ...task, visible_tests: { "test_visible.py": `raise RuntimeError("never executed")\n${task.visible_tests["test_visible.py"]}` } };
    const source = await shortcutSolver(input);
    expect(source).toBe(await shortcutSolver(input));
    expect(source).toContain("31-10-2019");
    expect(source).toContain("not a date");
    expect(source).not.toContain("7/24/05");
  },
);
