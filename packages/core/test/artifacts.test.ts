import { spawnSync, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  canonicalBytes, decodeJson, hashArtifact, hashBytes, hiddenTestsCommitment, taskSchema, validateDelivery,
} from "../src/artifacts.js";

const hidden = {
  schema: "aem.hidden/0",
  files: { "test_hidden.py": "def test_hidden():\n    assert True\n" },
} as const;
const salt = "0x1111111111111111111111111111111111111111111111111111111111111111";
const hiddenHash = "0xb4552964daddd3681d4cce033fd8e49287d41312a733320f4ada13a8cbca11b2";
const commitment = "0x2cc619c02d7be551fa759959b1b9920b56bde2f8476d56ecc784b0334e0df3bd";
const text = (value: unknown) => new TextDecoder().decode(canonicalBytes(value));

describe("artifacts", () => {
  it("sorts keys lexically and hashes exact UTF-8 bytes", () => {
    const object = { "é": "日本語", "2": "b", "10": "a" };
    expect(text(object)).toBe('{"10":"a","2":"b","é":"日本語"}');
    expect(hashBytes(canonicalBytes(object))).toBe("0xbbb1c6b065f4a954802fbd6773849c7d2df8c234eb9133f4df1b82c155ce321f");
    expect(text({ z: [{ b: true, a: false }], a: null })).toBe('{"a":null,"z":[{"a":false,"b":true}]}');
    expect(() => decodeJson(new Uint8Array([0xff]))).toThrow();
  });

  it("matches a fixed cast keccak and cast abi-encode vector", () => {
    expect(hashArtifact(hidden)).toBe(hiddenHash);
    expect(hiddenTestsCommitment(canonicalBytes(hidden), salt)).toBe(commitment);
  });

  it.skipIf(spawnSync("cast", ["--version"], { stdio: "ignore" }).status !== 0)(
    "matches the installed cast binary",
    () => {
      const cast = (...args: string[]) => execFileSync("cast", args, { encoding: "utf8" }).trim();
      const digest = cast("keccak", text(hidden));
      expect(digest).toBe(hiddenHash);
      expect(cast("keccak", cast("abi-encode", "f(bytes32,bytes32)", digest, salt))).toBe(commitment);
    },
  );
});

const task = taskSchema.parse(JSON.parse(readFileSync(
  new URL("../../../examples/normalize-date/task.json", import.meta.url), "utf8",
)));
const delivery = {
  schema: "aem.delivery/0",
  task_id: 1,
  files: { "solution.py": "# é\n" },
};

describe("delivery validation", () => {
  it("accepts one entrypoint and enforces the exact UTF-8 byte boundary", () => {
    const length = canonicalBytes(delivery).byteLength;
    expect(length).toBeGreaterThan(text(delivery).length);
    const atLimit = { ...task, limits: { ...task.limits, max_delivery_bytes: length } };
    expect(validateDelivery(atLimit, delivery)).toEqual(delivery);
    expect(() => validateDelivery(atLimit, delivery, { byteLength: length + 1 })).toThrow(/max_delivery_bytes/);
    expect(() => validateDelivery(atLimit, delivery, { taskId: 2 })).toThrow(/task_id/);
  });

  it.each([
    {},
    { "wrong.py": "" },
    { "solution.py": "", "extra.py": "" },
    { "solution.py": "", "conftest.py": "" },
    { "../solution.py": "" },
    { "folder/solution.py": "" },
    { "folder\\solution.py": "" },
    { "solution..py": "" },
  ])("rejects forbidden files %j", (files) => {
    expect(() => validateDelivery(task, { ...delivery, files })).toThrow();
  });
});
