// Sets up a demo creator's own name on Sepolia: a payout key of its own in ~/.veyra-keys, the EVM address,
// and the Hedera account declared per ENSIP-28 with consent signed by that key (not a coin type).
// PREFER_TOKEN=0.0.x adds an ENSIP-31 payment preference for that HTS token on Hedera.
// PREFER_CHAIN=1301 instead makes an EVM-only creator: an ENSIP-31 preference for native ETH on that chain and
// the ENSIP-11 address for it, with no Hedera declaration (the agent pays them through Uniswap v4 there).
// Run after `node scripts/ens-register.mjs <label>`.
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createPublicClient, createWalletClient, http, parseAbi, encodeFunctionData, encodeAbiParameters, namehash, toHex } from "viem";
import { packetToBytes } from "viem/ens";
import { generatePrivateKey, privateKeyToAccount, privateKeyToAddress } from "viem/accounts";
import { sepolia } from "viem/chains";

const label = process.argv[2];
if (!label) throw new Error("usage: node scripts/ens-creator.mjs <label>");
const name = `${label}.eth`;
const keysDir = process.env.VEYRA_KEYS_DIR ?? join(homedir(), ".veyra-keys");
const keysFile = join(keysDir, "keys.json");
const keys = JSON.parse(readFileSync(keysFile, "utf8"));
const { resolver } = JSON.parse(readFileSync(join(keysDir, `ens-${label}.json`), "utf8"));
const hederaChainId = Number(process.env.HEDERA_CHAIN_ID ?? 296);
const preferChain = process.env.PREFER_CHAIN ? Number(process.env.PREFER_CHAIN) : null;
const description = process.env.CREATOR_DESCRIPTION ?? (preferChain ? "Creator. Paid in ETH on Unichain." : "Creator. Paid in USDC on Hedera.");

keys[`creator:${label}`] ??= generatePrivateKey();
writeFileSync(keysFile, JSON.stringify(keys, null, 2) + "\n", { mode: 0o600 });
const payout = privateKeyToAddress(keys[`creator:${label}`]);

const account = privateKeyToAccount(keys.owner);
const transport = http(process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com");
const pub = createPublicClient({ chain: sepolia, transport });
const wallet = createWalletClient({ chain: sepolia, transport, account });
const abi = parseAbi([
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
  "function setText(bytes name, string key, string value)",
  "function setData(bytes name, string key, bytes value)",
  "function multicall(bytes[] calls) returns (bytes[])",
]);
const dns = toHex(packetToBytes(name));
const hex = (n, bytes) => n.toString(16).padStart(bytes * 2, "0");
const e7930 = (chainId, address) => {
  let ref = BigInt(chainId).toString(16);
  if (ref.length % 2) ref = `0${ref}`;
  const a = address ? address.slice(2).toLowerCase() : "";
  return `0x00010000${hex(ref.length / 2, 1)}${ref}${hex(a.length / 2, 1)}${a}`;
};
const creatorAcct = privateKeyToAccount(keys[`creator:${label}`]);
const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 365 * 24 * 3600);
const signature = await creatorAcct.signTypedData({
  domain: { name: "ENS Name Owned Accounts", version: "1", chainId: sepolia.id },
  types: { Consent: [{ name: "node", type: "bytes32" }, { name: "accountChainId", type: "uint256" }, { name: "account", type: "address" }, { name: "expiresAt", type: "uint256" }] },
  primaryType: "Consent",
  message: { node: namehash(name), accountChainId: BigInt(hederaChainId), account: payout, expiresAt },
});
const call = (functionName, args) => encodeFunctionData({ abi, functionName, args });
const calls = preferChain
  ? [
      call("setAddress", [dns, 60n, payout]),
      call("setAddress", [dns, BigInt((0x80000000 | preferChain) >>> 0), payout]),
      call("setText", [dns, "description", description]),
      call("setData", [dns, "payment-preference", e7930(preferChain)]),
    ]
  : [
      call("setAddress", [dns, 60n, payout]),
      call("setData", [dns, `accounts[${hederaChainId}]`, encodeAbiParameters([{ type: "address" }], [payout])]),
      call("setData", [dns, `accounts[${hederaChainId}][${payout.toLowerCase()}]`, encodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], [expiresAt, signature])]),
      call("setText", [dns, "description", description]),
    ];
if (process.env.PREFER_TOKEN && !preferChain) {
  const num = BigInt(process.env.PREFER_TOKEN.split(".")[2]);
  calls.push(call("setData", [dns, "payment-preference", e7930(hederaChainId, `0x${hex(num, 20)}`)]));
}
const { request } = await pub.simulateContract({ account, address: resolver, abi, functionName: "multicall", args: [calls] });
const hash = await wallet.writeContract(request);
const r = await pub.waitForTransactionReceipt({ hash });
console.log(`${name} -> ${payout}: ${r.status} ${hash}`);
