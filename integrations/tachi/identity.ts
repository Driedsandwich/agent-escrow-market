import { pathToFileURL } from "node:url";
import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import { bech32m } from "@scure/base";
import { evmAddressFromPubKey } from "@tachibtc/tachi-sdk-ts";
import { getAddress, hexToBytes } from "viem";

export function tachiIdentity(value: string | undefined) {
  if (!value || !/^(?:0x)?[0-9a-f]{64}$/i.test(value)) throw new Error("Missing or invalid TACHI_PRIVATE_KEY");
  const key = hexToBytes(`0x${value.replace(/^0x/i, "")}`);
  if (!secp256k1.utils.isValidSecretKey(key)) throw new Error("Invalid TACHI_PRIVATE_KEY");
  const xOnly = schnorr.getPublicKey(key);
  return {
    pubkey: Buffer.from(xOnly).toString("hex"),
    address: getAddress(evmAddressFromPubKey(xOnly)),
    bitcoinAddress: bech32m.encode("tb", [1, ...bech32m.toWords(xOnly)]),
    evenY: secp256k1.getPublicKey(key)[0] === 2,
    sign: (digest: Uint8Array) => schnorr.sign(digest, key),
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const { pubkey, address, bitcoinAddress, evenY } = tachiIdentity(process.env.TACHI_PRIVATE_KEY);
    if (process.argv.includes("--require-even-y") && !evenY) throw new Error("Use an even-Y Tachi key for viem account compatibility");
    console.log(JSON.stringify({ pubkey, address, bitcoinAddress, evenY }, null, 2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
