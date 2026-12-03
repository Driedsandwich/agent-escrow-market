import { spawnSync, execFileSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { erc20Abi, erc8183Abi, payOnPassHookAbi } from "../src/abi.js";

const forgeAvailable = spawnSync("forge", ["--version"], { stdio: "ignore" }).status === 0;
const require = createRequire(import.meta.url);

function normalizedAbi(abi: readonly unknown[]) {
  // Solidity also supplies redundant internalType fields for ordinary types.
  const stripRedundantTypes = (key: string, value: unknown) =>
    key === "internalType" && typeof value === "string" && !/^(struct|enum) /.test(value)
      ? undefined : value;
  const sortKey = (item: unknown) => JSON.stringify(item, stripRedundantTypes);
  return abi.map((item) => JSON.parse(sortKey(item)))
    .sort((a, b) => `${a.type}:${a.name}`.localeCompare(`${b.type}:${b.name}`));
}

describe.skipIf(!forgeAvailable)("Solidity ABI parity via forge inspect", () => {
  it.each([
    ["IERC8183", erc8183Abi],
    ["IPayOnPassHook", payOnPassHookAbi],
    ["IERC20", erc20Abi],
  ] as const)("%s matches its Solidity interface", (name, localAbi) => {
    const temp = mkdtempSync(join(tmpdir(), "aem-abi-"));
    try {
      mkdirSync(join(temp, "src"));
      const sources = new URL("../../../contracts/src/interfaces/", import.meta.url);
      cpSync(sources, join(temp, "src", "interfaces"), { recursive: true });
      copyFileSync(
        require.resolve("@openzeppelin/contracts/token/ERC20/IERC20.sol"),
        join(temp, "src", "interfaces", "IERC20.sol"),
      );
      writeFileSync(join(temp, "foundry.toml"), '[profile.default]\nevm_version = "cancun"\n');
      const abi = execFileSync("forge", [
        "inspect", "--root", temp, "--use", process.env.AEM_SOLC_PATH ?? "0.8.28",
        `src/interfaces/${name}.sol:${name}`, "abi", "--json",
      ], { cwd: temp, encoding: "utf8", timeout: 90_000 });
      expect(normalizedAbi(localAbi)).toEqual(normalizedAbi(JSON.parse(abi)));
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }, 100_000);
});
