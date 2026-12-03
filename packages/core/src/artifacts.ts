import { encodeAbiParameters, hexToBytes, keccak256, toHex } from "viem";
import type { Hex } from "viem";
import { z } from "zod";

export const bytes32Schema = z.custom<Hex>(
  (input) => typeof input === "string" && /^0x[0-9a-fA-F]{64}$/.test(input),
  "Expected a 32-byte hex string",
);
export const taskIdSchema = z.number().int().nonnegative().safe();

const pythonFilename = z.string().endsWith(".py").refine(
  (name) => !/[\/\\\u0000-\u001f\u007f]|\.\./u.test(name) && name !== "conftest.py" &&
    Buffer.byteLength(name) <= 255 && Buffer.from(name, "utf8").toString("utf8") === name,
  "Expected a flat Python filename other than conftest.py",
);
const pythonSource = z.string().refine(
  (source) => Buffer.from(source, "utf8").toString("utf8") === source,
  "Python source must be valid UTF-8",
);
const pythonFiles = z.record(pythonFilename, pythonSource);

const taskObject = z.object({
  schema: z.literal("aem.task/0"),
  title: z.string(),
  language: z.literal("python"),
  entrypoint: pythonFilename,
  function: z.string().min(1),
  description: z.string(),
  visible_tests: pythonFiles.refine((files) => Object.keys(files).length > 0, "Visible tests are required"),
  hidden_tests_commit: bytes32Schema,
  limits: z.object({
    timeout_seconds: z.number().finite().positive(),
    max_delivery_bytes: z.number().int().positive().safe(),
  }).strict(),
}).strict();

const distinctEntrypoint = (task: Pick<z.infer<typeof taskObject>, "visible_tests" | "entrypoint">) =>
  !Object.hasOwn(task.visible_tests, task.entrypoint);
const entrypointConflict = "A visible test has the same name as the entrypoint";

export const taskSchema = taskObject.refine(distinctEntrypoint, entrypointConflict);
export const taskDraftSchema = taskObject.partial({ hidden_tests_commit: true }).refine(
  distinctEntrypoint,
  entrypointConflict,
);

export const deliverySchema = z.object({
  schema: z.literal("aem.delivery/0"),
  task_id: taskIdSchema,
  files: pythonFiles.refine((files) => Object.keys(files).length === 1, "Exactly one delivery file is required"),
}).strict();

export const hiddenTestsSchema = z.object({
  schema: z.literal("aem.hidden/0"),
  files: pythonFiles,
}).strict();

export const hiddenRevealSchema = hiddenTestsSchema.extend({
  task_id: taskIdSchema,
  salt: bytes32Schema,
});

const counts = {
  passed: z.number().int().nonnegative().safe(),
  total: z.number().int().nonnegative().safe(),
};
export const reportSchema = z.object({
  schema: z.literal("aem.report/0"),
  task_id: taskIdSchema,
  delivery_hash: bytes32Schema,
  visible: z.object(counts).strict(),
  hidden: z.object({ revealed: z.boolean(), ...counts }).strict(),
  delivery_valid: z.boolean(),
  verdict: z.enum(["complete", "reject"]),
  reason: z.string().min(1),
  runner: z.object({
    image: z.string().min(1),
    network: z.literal("none"),
    seconds: z.number().finite().nonnegative(),
  }).strict(),
}).strict().refine((report) =>
  report.visible.passed <= report.visible.total &&
  report.hidden.passed <= report.hidden.total &&
  (report.hidden.revealed || report.hidden.total === 0) &&
  (report.verdict !== "complete" || (
    report.delivery_valid && report.visible.total > 0 &&
    report.visible.passed === report.visible.total && report.hidden.passed === report.hidden.total
  )),
"Report counts and verdict are inconsistent");

export type Task = z.infer<typeof taskSchema>;
export type Delivery = z.infer<typeof deliverySchema>;
export type HiddenTests = z.infer<typeof hiddenTestsSchema>;
export type HiddenReveal = z.infer<typeof hiddenRevealSchema>;
export type Report = z.infer<typeof reportSchema>;

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${Array.from(value, canonicalJson).join(",")}]`;
  }
  if (typeof value === "object" && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    const fields = value as Record<string, unknown>;
    return `{${Object.keys(fields).sort().map((key) =>
      `${JSON.stringify(key)}:${canonicalJson(fields[key])}`).join(",")}}`;
  }
  throw new TypeError("Artifact values must be JSON data");
}

export function canonicalBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(canonicalJson(value));
}

export function decodeJson(bytes: Uint8Array | Hex): unknown {
  const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  return JSON.parse(utf8.decode(typeof bytes === "string" ? hexToBytes(bytes) : bytes));
}

export function hashBytes(bytes: Uint8Array | Hex): Hex {
  return keccak256(bytes);
}

export function hashArtifact(artifact: Task | Delivery | HiddenTests | Report): Hex {
  return hashBytes(canonicalBytes(artifact));
}

export function encodeArtifact(artifact: Task | Delivery | HiddenTests | Report): Hex {
  return toHex(canonicalBytes(artifact));
}

export function hiddenTestsCommitment(hiddenTests: Uint8Array | Hex, salt: Hex): Hex {
  return keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [
    hashBytes(hiddenTests), bytes32Schema.parse(salt),
  ]));
}

export function validateDelivery(
  task: Task,
  input: unknown,
  options: { taskId?: number; byteLength?: number } = {},
): Delivery {
  const delivery = deliverySchema.parse(input);
  if (!Object.hasOwn(delivery.files, task.entrypoint)) {
    throw new Error("The delivery file must match the task entrypoint");
  }
  if (options.taskId !== undefined && delivery.task_id !== options.taskId) {
    throw new Error("The delivery task_id does not match this job");
  }
  if ((options.byteLength ?? canonicalBytes(delivery).byteLength) > task.limits.max_delivery_bytes) {
    throw new Error("Delivery exceeds limits.max_delivery_bytes");
  }
  return delivery;
}
