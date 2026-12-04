// Sets up a demo creator's own name on Sepolia: a payout key of its own in ~/.veyra-keys, and the
// name's EVM and Hedera address records pointing at it. Run after `node scripts/ens-register.mjs <label>`.
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createPublicClient, createWalletClient, http, parseAbi, encodeFunctionData, toHex } from "viem";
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
const description = process.env.CREATOR_DESCRIPTION ?? "Creator. Paid in USDC on Hedera.";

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
  "function multicall(bytes[] calls) returns (bytes[])",
]);
const dns = toHex(packetToBytes(name));
const hederaCoin = BigInt((0x80000000 | hederaChainId) >>> 0);
const calls = [
  encodeFunctionData({ abi, functionName: "setAddress", args: [dns, 60n, payout] }),
  encodeFunctionData({ abi, functionName: "setAddress", args: [dns, hederaCoin, payout] }),
  encodeFunctionData({ abi, functionName: "setText", args: [dns, "description", description] }),
];
const { request } = await pub.simulateContract({ account, address: resolver, abi, functionName: "multicall", args: [calls] });
const hash = await wallet.writeContract(request);
const r = await pub.waitForTransactionReceipt({ hash });
console.log(`${name} -> ${payout}: ${r.status} ${hash}`);
