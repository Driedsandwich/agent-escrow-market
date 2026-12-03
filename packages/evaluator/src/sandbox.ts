import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";

export const DEFAULT_RUNNER_IMAGE = "aem-runner:python3.12-pytest8.4.2";

const count = z.number().int().nonnegative().safe();
const fileResult = z.object({
  passed: count,
  failed: count,
  errors: count,
  total: count,
  collected: count,
  static_total: count.nullable(),
  failed_node_ids: z.array(z.string()),
  problem: z.string().nullable(),
}).strict().refine((file) => file.passed + file.failed + file.errors === file.total);
const runnerResult = z.object({
  files: z.record(fileResult),
  problem: z.string().nullable(),
}).strict();

interface SandboxInputs {
  image: string;
  entrypoint: string;
  solutionDir: string;
  testsDir: string;
  timeoutSeconds: number;
}

export class SandboxUnavailableError extends Error {}

const exec = promisify(execFile);

function dockerEnv(): NodeJS.ProcessEnv {
  const keys = [
    "PATH", "HOME", "XDG_RUNTIME_DIR", "DOCKER_HOST", "DOCKER_CONTEXT",
    "DOCKER_CONFIG", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH",
  ];
  return Object.fromEntries(keys.map((key) => [key, process.env[key]]));
}

export async function runSandbox(inputs: SandboxInputs): Promise<z.infer<typeof runnerResult>> {
  const name = `aem-eval-${randomUUID()}`;
  const env = dockerEnv();
  const args = [
    "run", "--rm", "--name", name, "--pull", "never",
    "--network", "none", "--read-only",
    "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777",
    "--memory", "256m", "--cpus", "1", "--pids-limit", "128",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--mount", `type=bind,source=${inputs.solutionDir},target=/in/solution,readonly`,
    "--mount", `type=bind,source=${inputs.testsDir},target=/in/tests,readonly`,
    "--", inputs.image, `--entrypoint=${inputs.entrypoint}`, `--timeout=${inputs.timeoutSeconds}`,
  ];

  let stdout: string;
  try {
    ({ stdout } = await exec("docker", args, {
      env,
      timeout: Math.max(1, Math.floor(inputs.timeoutSeconds * 1000)),
      killSignal: "SIGKILL",
      maxBuffer: 512 * 1024,
    }));
  } catch (error) {
    try {
      await exec("docker", ["rm", "-f", name], { env, timeout: 5000, killSignal: "SIGKILL" });
    } catch {
      // --rm may already have removed the container.
    }
    const failure = error as { code?: string | number; killed?: boolean };
    if (failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      return { files: {}, problem: "Docker runner output exceeded the limit" };
    }
    if (failure.killed) return { files: {}, problem: "Evaluation exceeded its wall-clock timeout" };
    if (failure.code === 137) return { files: {}, problem: "Runner was killed in the sandbox" };
    throw new SandboxUnavailableError("Docker could not start or run the evaluator image");
  }

  try {
    return runnerResult.parse(JSON.parse(stdout.trim()));
  } catch {
    return { files: {}, problem: "Runner did not return a valid JSON result" };
  }
}
