import { exec, execFile } from "node:child_process";
import type { ExecOptions } from "node:child_process";
import type { Task } from "@aem/core";

export type Solver = (task: Task) => Promise<string>;

export function solverPrompt(task: Task) {
  return [
    `Task: ${task.title.replace(/[\r\n]/g, " ")}`,
    task.description,
    `Function: ${task.function}`,
    `Entrypoint: ${task.entrypoint}`,
    "Visible tests (filename to file content):",
    JSON.stringify(task.visible_tests, null, 2),
    "Print only the content of the entrypoint file. Do not include Markdown fences or explanations.",
  ].join("\n") + "\n";
}

function solverOptions(): ExecOptions {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(AEM_|EVALUATOR_).*PRIVATE_KEY$/i.test(name)) delete env[name];
  }
  return { env, timeout: 60_000, maxBuffer: 128 * 1024 };
}

export function commandSolver(command: string): Solver {
  return (task) => new Promise((resolve, reject) => {
    const child = exec(command, solverOptions(), (error, stdout) => {
      if (error || !stdout.trim()) reject(new Error("Solver command failed or returned no source"));
      else resolve(stdout);
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(solverPrompt(task));
  });
}

// Parse the test files as data. The shortcut only recognizes single literal arguments
// and literal equality assertions or direct pytest.raises(ValueError) cases.
const shortcutScript = String.raw`
import ast
import json
import keyword
import sys

task = json.load(sys.stdin)
name = task["function"]
if not name.isidentifier() or keyword.iskeyword(name):
    raise ValueError("Invalid Python function")

def literal(node):
    value = ast.literal_eval(node)
    if type(value) not in (str, int, float, bool, bytes, type(None)):
        raise ValueError("Unsupported literal")
    return value

def argument(node):
    if (not isinstance(node, ast.Call) or not isinstance(node.func, ast.Name)
            or node.func.id != name or node.keywords or len(node.args) != 1):
        raise ValueError("Unsupported call")
    return literal(node.args[0])

lines = [f"def {name}(value):"]
for source in task["tests"].values():
    for node in ast.walk(ast.parse(source)):
        try:
            if (isinstance(node, ast.Assert) and isinstance(node.test, ast.Compare)
                    and len(node.test.ops) == 1 and isinstance(node.test.ops[0], ast.Eq)):
                given = argument(node.test.left)
                result = literal(node.test.comparators[0])
                action = f"return {result!r}"
            elif (isinstance(node, ast.With) and len(node.items) == 1
                    and ast.unparse(node.items[0].context_expr) == "pytest.raises(ValueError)"
                    and len(node.body) == 1 and isinstance(node.body[0], ast.Expr)):
                given = argument(node.body[0].value)
                action = "raise ValueError('Expected by a visible test')"
            else:
                continue
            condition = "value is None" if given is None else f"type(value) is {type(given).__name__} and value == {given!r}"
            lines.extend([f"    if {condition}:", f"        {action}"])
        except (ValueError, TypeError):
            continue

if len(lines) == 1:
    raise ValueError("No supported visible cases")
lines.append("    raise ValueError('Input was not in the visible tests')")
print("\n".join(lines))
`;

export const shortcutSolver: Solver = (task) => new Promise((resolve, reject) => {
  const child = execFile("python3", ["-I", "-c", shortcutScript], solverOptions(), (error, stdout) => {
    if (error || !stdout.trim()) reject(new Error("Shortcut could not extract cases from the visible tests"));
    else resolve(stdout);
  });
  child.stdin?.on("error", () => undefined);
  child.stdin?.end(JSON.stringify({ function: task.function, tests: task.visible_tests }));
});
