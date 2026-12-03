import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createPublicClient, createWalletClient, http, parseAbi, encodeFunctionData, toHex } from "viem";
import { packetToBytes } from "viem/ens";
import { privateKeyToAccount, privateKeyToAddress } from "viem/accounts";
import { sepolia } from "viem/chains";

const root = process.env.ENS_ROOT ?? "veyra.eth";
const keysDir = process.env.VEYRA_KEYS_DIR ?? join(homedir(), ".veyra-keys");
const keys = JSON.parse(readFileSync(join(keysDir, "keys.json"), "utf8"));
const { resolver } = JSON.parse(readFileSync(join(keysDir, `ens-${root.split(".")[0]}.json`), "utf8"));
const publicUrl = process.env.PUBLIC_URL ?? "https://veyra.lucel.co";
const hederaChainId = Number(process.env.HEDERA_CHAIN_ID ?? 296);

const account = privateKeyToAccount(keys.owner);
const transport = http(process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com");
const pub = createPublicClient({ chain: sepolia, transport });
const wallet = createWalletClient({ chain: sepolia, transport, account });
const abi = parseAbi([
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
  "function setText(bytes name, string key, string value)",
  "function multicall(bytes[] calls) returns (bytes[])",
]);

const dns = (name) => toHex(packetToBytes(name));
const hederaCoin = BigInt((0x80000000 | hederaChainId) >>> 0);
const addr = (name, coin, a) => encodeFunctionData({ abi, functionName: "setAddress", args: [dns(name), coin, a] });
const text = (name, k, v) => encodeFunctionData({ abi, functionName: "setText", args: [dns(name), k, v] });

const agent = privateKeyToAddress(keys.agent);
const treasury = privateKeyToAddress(keys.treasury);
const verifier = privateKeyToAddress(keys.verifier);

const calls = [
  addr(root, 60n, account.address),
  text(root, "description", "Settles creator payouts from a signed view count."),
  text(root, "url", publicUrl),
  addr(`settler.${root}`, 60n, agent),
  addr(`settler.${root}`, hederaCoin, agent),
  text(`settler.${root}`, "description", "The Veyra settlement agent."),
  text(`settler.${root}`, "agent-context", "Pays a creator their share of a campaign from a signed view count. Code fixes the amount and the recipient; the agent picks the route. Every payout is receipted on Hedera."),
  text(`settler.${root}`, "agent-endpoint[web]", `${publicUrl}/agent`),
  text(`settler.${root}`, "url", publicUrl),
  addr(`treasury.${root}`, 60n, treasury),
  addr(`treasury.${root}`, hederaCoin, treasury),
  text(`treasury.${root}`, "description", "The float creator payouts leave from."),
  addr(`verifier.${root}`, 60n, verifier),
  text(`verifier.${root}`, "description", "Signs verified results. Its coin type 60 address is the key Veyra checks."),
];

const { request } = await pub.simulateContract({ account, address: resolver, abi, functionName: "multicall", args: [calls] });
const hash = await wallet.writeContract(request);
const r = await pub.waitForTransactionReceipt({ hash });
console.log(`records: ${r.status} ${hash} (${calls.length} writes on ${resolver})`);
